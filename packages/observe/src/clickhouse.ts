import { readFileSync, readdirSync } from 'node:fs'

import {
  FINGERPRINT_ATTRIBUTE,
  FRAMES_ATTRIBUTE,
  MAX_CODE_FILES,
  MAX_CODE_LINES,
  MAX_EVENT_USER_NAMES,
  MAX_EXPOSURE_FLAGS,
  MAX_FACET_DURATIONS,
  MAX_ISSUE_BROWSERS,
  MAX_ISSUE_HOUR_ISSUES,
  MAX_TRACE_HOURS,
  REPLAY_ID_ATTRIBUTE,
  applyObserveChange,
  hasTraceHours,
  deviceName,
  observeAuditEntry,
} from '@benchdog-ts/core'
import type {
  AuditInput,
  CodeFile,
  CodeLine,
  CodeQuery,
  TraceFacets,
  EventCount,
  EventUsers,
  ExposureCount,
  EventCountQuery,
  LogQuery,
  LogRecord,
  ObserveAuditEntry,
  ObserveConfig,
  ObserveConfigChange,
  ObserveConfigStore,
  ObserveStore,
  PrivacyStore,
  AliasEntry,
  ConsentEntry,
  SubjectExport,
  ExperimentQuery,
  ExperimentUnit,
  AiModelUsage,
  AlertMetric,
  ReplayChunk,
  ReplayErrorQuery,
  ReplayList,
  ReplayMeta,
  ReplayQuery,
  ReplaySummary,
  TraceQuery,
  TraceSummary,
  BrowserCount,
  IssueBrowserQuery,
  IssueEventQuery,
  IssueGroup,
  IssueHour,
  RejectCount,
  SourceMap,
  SourceMapRelease,
  SourceMapStore,
  SpanRecord,
  TimeRange,
} from '@benchdog-ts/core'

import { isoToNanos, nanosToIso } from './otlp.js'
import { byErrorsAndSpans, lineContext } from './code.js'

/** How to reach ClickHouse over its HTTP interface (port 8123). */
export interface ClickHouseOptions {
  /** For example `http://localhost:8123`. A user and a password in the URL are also used. */
  url: string
  /** Default `benchdog`. */
  database?: string
  username?: string
  password?: string
  fetch?: typeof globalThis.fetch
}

/** A parameter of a query. ClickHouse binds it as `{name:Type}`, so no value is in the SQL. */
type Param = string | number | bigint | string[]

const PARAM_ESCAPES: [RegExp, string][] = [
  [/\\/g, '\\\\'],
  [/\t/g, '\\t'],
  [/\n/g, '\\n'],
  [/\r/g, '\\r'],
]

/** A list of strings as a ClickHouse `Array(String)` parameter. */
const chArray = (items: string[]) =>
  `[${items.map(i => `'${i.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join(',')}]`

/**
 * The text of a parameter. ClickHouse reads a `String` in its "escaped" format: with no escape, a
 * tab or a new line is an error, and the two characters `\n` are a new line.
 */
const paramText = (value: Param): string => {
  if (Array.isArray(value)) return chArray(value)
  return PARAM_ESCAPES.reduce((text, [from, to]) => text.replace(from, () => to), String(value))
}

/** The headers of a request: the content type, and the user and the password when there are any. */
function credentialHeaders(options: ClickHouseOptions, url: URL): Record<string, string> {
  const username = options.username ?? decodeURIComponent(url.username)
  const password = options.password ?? decodeURIComponent(url.password)
  const headers: Record<string, string> = { 'content-type': 'text/plain; charset=utf-8' }
  if (username) headers['x-clickhouse-user'] = username
  if (password) headers['x-clickhouse-key'] = password
  return headers
}

/** A small client for the ClickHouse HTTP interface. It has no dependencies. */
export class ClickHouseClient {
  readonly database: string
  private readonly options: ClickHouseOptions

  constructor(options: ClickHouseOptions) {
    this.options = options
    this.database = options.database ?? 'benchdog'
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(this.database)) {
      throw new Error(`The database name "${this.database}" is not a plain identifier`)
    }
  }

  private async send(sql: string, params: Record<string, Param> = {}): Promise<string> {
    const url = new URL(this.options.url)
    const headers = credentialHeaders(this.options, url)
    url.username = ''
    url.password = ''
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(`param_${name}`, paramText(value))
    }
    const response = await (this.options.fetch ?? globalThis.fetch)(url, {
      method: 'POST',
      headers,
      body: sql,
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`ClickHouse: ${text.trim()}`)
    return text
  }

  /** Runs a statement that gives no rows. */
  async exec(sql: string, params?: Record<string, Param>): Promise<void> {
    await this.send(sql, params)
  }

  /** Inserts rows (`FORMAT JSONEachRow`). */
  async insert(table: string, rows: Record<string, unknown>[]): Promise<void> {
    await this.send(
      `INSERT INTO ${this.database}.${table} FORMAT JSONEachRow\n${rows.map(r => JSON.stringify(r)).join('\n')}`,
    )
  }

  /** Runs a query, and gives its rows (`FORMAT JSONEachRow`). */
  async query<T>(sql: string, params?: Record<string, Param>): Promise<T[]> {
    const text = await this.send(`${sql}\nFORMAT JSONEachRow`, params)
    return text
      .split('\n')
      .filter(line => line !== '')
      .map(line => JSON.parse(line) as T)
  }
}

const SCHEMA_DIR = new URL('../schema/', import.meta.url)

/** The schema files of the package, in order. Each one is a list of idempotent statements. */
export function schemaFiles(): { name: string; sql: string }[] {
  return readdirSync(SCHEMA_DIR)
    .filter(name => name.endsWith('.sql'))
    .sort()
    .map(name => ({ name, sql: readFileSync(new URL(name, SCHEMA_DIR), 'utf8') }))
}

/** The statements of a schema file, for one database. */
export function schemaStatements(sql: string, database: string): string[] {
  return sql
    .replace(/--[^\n]*/g, '')
    .replaceAll('{db}', database)
    .split(';')
    .map(statement => statement.trim())
    .filter(statement => statement !== '')
}

/** The number of days that ClickHouse keeps each type of data (TTL). */
export interface Retention {
  /** Spans. Default 14. */
  tracesDays?: number
  /** Log records that are not events. Default 14. */
  logsDays?: number
  /** Analytics events. Default 395 (13 months). */
  eventsDays?: number
  /** Rejected events. Default 30. */
  rejectsDays?: number
  /** Session replay chunks. Default 30. */
  replaysDays?: number
}

const TTL_COLUMNS: [keyof Retention, string, string][] = [
  ['tracesDays', 'otel_traces', 'Timestamp'],
  ['tracesDays', 'otel_traces_trace_id_ts', 'Start'],
  ['logsDays', 'otel_logs', 'Timestamp'],
  ['eventsDays', 'bd_events', 'Timestamp'],
  ['rejectsDays', 'bd_event_rejects', 'Timestamp'],
  ['replaysDays', 'bd_replays', 'Timestamp'],
]

/**
 * Creates the database and the tables, and applies the retention. Each statement is idempotent,
 * so it is safe to run on each start. The docker compose file runs the same files from
 * `/docker-entrypoint-initdb.d`.
 */
export async function migrate(client: ClickHouseClient, retention: Retention = {}): Promise<void> {
  for (const file of schemaFiles()) {
    for (const statement of schemaStatements(file.sql, client.database)) {
      await client.exec(statement)
    }
  }
  for (const [key, table, column] of TTL_COLUMNS) {
    const days = retentionDays(retention, key)
    if (days === undefined) continue
    await client.exec(
      `ALTER TABLE ${client.database}.${table} MODIFY TTL toDateTime(${column}) + toIntervalDay(${days})`,
    )
  }
}

/** The days of a type of data, or `undefined` when they do not change. Throws for a bad number. */
function retentionDays(retention: Retention, key: keyof Retention): number | undefined {
  const days = retention[key]
  if (days !== undefined && (!Number.isInteger(days) || days < 1))
    throw new RangeError(`${key} must be a whole number of 1 or more`)
  return days
}

const RANGE = `Timestamp >= fromUnixTimestamp64Nano({from:Int64}) AND Timestamp < fromUnixTimestamp64Nano({to:Int64})`

/**
 * The identity of a log record: `user.id`, else `benchdog.anonymous_id` (the console API data
 * PRD, glossary).
 */
const IDENTITY = `if(LogAttributes['user.id'] != '', LogAttributes['user.id'], LogAttributes['benchdog.anonymous_id'])`
const HAS_IDENTITY = `(LogAttributes['user.id'] != '' OR LogAttributes['benchdog.anonymous_id'] != '')`

const rangeParams = (query: { from: string; to: string }) => ({
  from: isoToNanos(query.from),
  to: isoToNanos(query.to),
})

/** A code file that is the file of the query, or ends with `/` and it (schema 007). */
const FILE_MATCH = '(CodeFile = {file:String} OR endsWith(CodeFile, {suffix:String}))'
const fileParams = (file: string) => ({ file, suffix: `/${file}` })

/**
 * A log search finds the records with the text in any letter case: `lowerUTF8(Body)` has
 * `lowerUTF8(q)`, as `toLowerCase` in the memory store. Do not use positionCaseInsensitiveUTF8:
 * it does not match a letter with a lower case of another length, for example the Kelvin sign.
 */
const BODY_MATCH = 'position(lowerUTF8(Body), lowerUTF8({q:String})) > 0'

/** The most index filters of one log search ({@link textFilters}). */
const MAX_TEXT_FILTERS = 8

/**
 * The filters and the parameters of the text of a log search: {@link BODY_MATCH}, and the
 * filters that the text index of the body can use (schema 008). Each run of 4 or more ASCII
 * letters and digits of the text, in lower case, is part of `lowerUTF8(q)`. Thus
 * `lowerUTF8(Body)` has the run in each record that {@link BODY_MATCH} finds. The filters keep
 * these records, and the index skips the granules with no token that has the run. A shorter run
 * cannot use the index (the setting `text_index_like_min_pattern_length`).
 *
 * Only the {@link MAX_TEXT_FILTERS} longest runs become filters: each filter is one more HTTP
 * parameter, and ClickHouse refuses a request with too many of them. A long run skips more
 * granules than a short run.
 */
const textFilters = (q: string | undefined): { sql: string; params: Record<string, string> } => {
  if (q === undefined) return { sql: '', params: {} }
  const words = [...new Set((q.match(/[A-Za-z0-9]{4,}/g) ?? []).map(w => w.toLowerCase()))]
    .sort((a, b) => b.length - a.length)
    .slice(0, MAX_TEXT_FILTERS)
  return {
    sql: [
      `AND ${BODY_MATCH}`,
      ...words.map((_, i) => `AND lowerUTF8(Body) LIKE {word${i}:String}`),
    ].join(' '),
    params: { q, ...Object.fromEntries(words.map((word, i) => [`word${i}`, `%${word}%`])) },
  }
}

/**
 * The level of `quantileExact` that gives the nearest rank: the value at place `ceil(q * n)`
 * (from 1). `quantileExact(q)` gives the value at index `floor(q * n)` (from 0).
 */
const NEAREST_RANK = (q: number) => String(q - 1e-9)

/** The newest record of a group of a code line query. */
interface LineRow {
  line: string | number
  newest: string
  fn: string
  service: string
  traceAt: string
  trace: string
  replayAt: string
  replay: string
}

// The newest record, the newest with a trace and the newest with a replay of each group.
const newestColumns = (attributes: string) => `
      toString(max(toUnixTimestamp64Nano(Timestamp))) AS newest,
      argMax(CodeFunction, Timestamp) AS fn,
      argMax(ServiceName, Timestamp) AS service,
      toString(maxIf(toUnixTimestamp64Nano(Timestamp), TraceId != '')) AS traceAt,
      argMaxIf(TraceId, Timestamp, TraceId != '') AS trace,
      toString(maxIf(toUnixTimestamp64Nano(Timestamp), ${attributes}['${REPLAY_ID_ATTRIBUTE}'] != '')) AS replayAt,
      argMaxIf(${attributes}['${REPLAY_ID_ATTRIBUTE}'], Timestamp, ${attributes}['${REPLAY_ID_ATTRIBUTE}'] != '') AS replay`

/** The span rows of a code line query: the span count and the p95 of each line. */
const codeSpanLinesSql = (db: string, where: string) =>
  `SELECT CodeLine AS line, count() AS spans,
                quantileExact(${NEAREST_RANK(0.95)})(Duration) / 1e6 AS p95, ${newestColumns('SpanAttributes')}
         FROM ${db}.otel_traces WHERE ${where} AND CodeLine > 0
         GROUP BY line ORDER BY line LIMIT ${MAX_CODE_LINES}`

/** The log rows of a code line query: the logs of each level, and the errors of each issue. */
const codeLogLinesSql = (db: string, where: string) =>
  `SELECT CodeLine AS line, LogAttributes['${FINGERPRINT_ATTRIBUTE}'] AS print,
                if(print = '', SeverityText, '') AS level, count() AS n,
                argMax(LogAttributes['${FRAMES_ATTRIBUTE}'], Timestamp) AS frames,
                argMax(CodeFile, Timestamp) AS file,
                ${newestColumns('LogAttributes')}
         FROM ${db}.otel_logs WHERE ${where} AND CodeLine > 0
         GROUP BY line, print, level`

type SpanLineRow = LineRow & { spans: string; p95: number }
type LogLineRow = LineRow & {
  print: string
  level: string
  n: string
  frames: string
  file: string
}
/** A line of a code query, with the times of its newest record, trace and replay. */
interface LineAcc {
  line: number
  fn: string
  service: string
  spans: number
  p95Ms: number
  errors: number
  logs: Record<string, number>
  at: bigint
  traceAt: bigint
  replayAt: bigint
  /** The newest trace and replay ids. A key is added when its first row comes, as before. */
  newest: { newestTraceId?: string; newestReplayId?: string }
}

const newLineAcc = (line: number): LineAcc => ({
  line,
  fn: '',
  service: '',
  spans: 0,
  p95Ms: 0,
  errors: 0,
  logs: {},
  at: -1n,
  traceAt: -1n,
  replayAt: -1n,
  newest: {},
})

/** The line of a row (it starts empty), with the function, service, trace and replay of the newest. */
function lineAcc(lines: Map<number, LineAcc>, r: LineRow): LineAcc {
  const number = Number(r.line)
  const line = lines.get(number) ?? newLineAcc(number)
  lines.set(number, line)
  if (BigInt(r.newest) > line.at) {
    line.at = BigInt(r.newest)
    line.fn = r.fn
    line.service = r.service
  }
  if (r.trace && BigInt(r.traceAt) > line.traceAt) {
    line.traceAt = BigInt(r.traceAt)
    line.newest.newestTraceId = r.trace
  }
  if (r.replay && BigInt(r.replayAt) > line.replayAt) {
    line.replayAt = BigInt(r.replayAt)
    line.newest.newestReplayId = r.replay
  }
  return line
}

/** The issues of each line with their counts, and the frames of the newest error record. */
interface LineErrors {
  issues: Map<number, { print: string; n: number }[]>
  errors: Map<number, { at: bigint; frames: string; file: string }>
}

/** Adds the error rows of a group to its line, to the issues of the line and to its newest error. */
function addErrorRow(found: LineErrors, line: LineAcc, r: LogLineRow): void {
  const n = Number(r.n)
  line.errors += n
  found.issues.set(line.line, [...(found.issues.get(line.line) ?? []), { print: r.print, n }])
  const known = found.errors.get(line.line)
  if (!known || BigInt(r.newest) > known.at) {
    found.errors.set(line.line, { at: BigInt(r.newest), frames: r.frames, file: r.file })
  }
}

/** Adds the log rows to their lines: the logs of each level, and the errors of each issue. */
function addLogRows(lines: Map<number, LineAcc>, rows: LogLineRow[]): LineErrors {
  const found: LineErrors = { issues: new Map(), errors: new Map() }
  for (const r of rows) {
    const line = lineAcc(lines, r)
    if (r.print) addErrorRow(found, line, r)
    else line.logs[r.level] = (line.logs[r.level] ?? 0) + Number(r.n)
  }
  return found
}

/** The lines of the result, in order: each with its issues and the context of its newest error. */
function finishLines(lines: Map<number, LineAcc>, { issues, errors }: LineErrors): CodeLine[] {
  return [...lines.values()]
    .sort((a, b) => a.line - b.line)
    .slice(0, MAX_CODE_LINES)
    .map(acc => {
      const error = errors.get(acc.line)
      const context = error && lineContext(error.frames, error.file, acc.line)
      return {
        line: acc.line,
        function: acc.fn,
        service: acc.service,
        spans: acc.spans,
        p95Ms: acc.p95Ms,
        errors: acc.errors,
        issues: (issues.get(acc.line) ?? [])
          .sort((a, b) => b.n - a.n || (a.print < b.print ? -1 : 1))
          .map(i => i.print),
        logs: acc.logs,
        ...acc.newest,
        ...(context ? { context } : {}),
      }
    })
}

/**
 * The filters of a trace search, and their parameters. `filters` selects the spans that match
 * and the traces of the release. `having` is the `HAVING` condition on `durationNs`, the
 * duration of a trace, in a query grouped by `TraceId`.
 */
function traceFilters(db: string, query: TraceQuery) {
  const filters = [
    query.service === undefined ? '' : 'AND ServiceName = {service:String}',
    query.name === undefined ? '' : 'AND positionCaseInsensitiveUTF8(SpanName, {name:String}) > 0',
    query.errors ? "AND StatusCode = 'Error'" : '',
    query.minDurationNs === undefined ? '' : 'AND Duration >= {min:UInt64}',
    query.release === undefined
      ? ''
      : `AND TraceId IN (SELECT TraceId FROM ${db}.otel_traces
                         WHERE Environment = {env:String} AND ${RANGE}
                           AND ResourceAttributes['service.version'] = {release:String})`,
  ].join(' ')
  const having = query.maxDurationNs === undefined ? '1' : 'durationNs <= {max:UInt64}'
  return { filters, having, params: traceFilterParams(query) }
}

/** The parameters of the filters of a trace search. */
const traceFilterParams = (query: TraceQuery) => ({
  ...(query.service === undefined ? {} : { service: query.service }),
  ...(query.name === undefined ? {} : { name: query.name }),
  ...(query.minDurationNs === undefined ? {} : { min: query.minDurationNs }),
  ...(query.release === undefined ? {} : { release: query.release }),
  ...(query.maxDurationNs === undefined ? {} : { max: Math.floor(query.maxDurationNs) }),
})

/** The duration of a trace in nanoseconds, in a query grouped by `TraceId`. */
const TRACE_DURATION_NS =
  'max(toUnixTimestamp64Nano(Timestamp) + Duration) - min(toUnixTimestamp64Nano(Timestamp))'

interface TraceSearchRow {
  TraceId: string
  start: string
  duration: string
  root: string
  service: string
  spans: string
  errors: string
  services: [string[], (string | number)[]]
}

/**
 * The SQL of a trace search. With no maximum duration, the newest matched traces are the
 * result, so the limit applies before the traces are grouped. With a maximum, it applies after.
 */
const searchTracesSql = (
  db: string,
  query: TraceQuery,
  { filters, having }: { filters: string; having: string },
) => {
  const early = query.maxDurationNs === undefined ? 'ORDER BY t DESC LIMIT {limit:UInt32}' : ''
  return `WITH matched AS (
         SELECT TraceId, min(Timestamp) AS t FROM ${db}.otel_traces
         WHERE Environment = {env:String} AND ${RANGE} ${filters}
         GROUP BY TraceId ${early}
       )
       SELECT TraceId,
              toString(min(toUnixTimestamp64Nano(Timestamp))) AS start,
              ${TRACE_DURATION_NS} AS durationNs,
              toString(durationNs) AS duration,
              if(countIf(ParentSpanId = '') > 0, argMinIf(SpanName, Timestamp, ParentSpanId = ''), argMin(SpanName, Timestamp)) AS root,
              if(countIf(ParentSpanId = '') > 0, argMinIf(ServiceName, Timestamp, ParentSpanId = ''), argMin(ServiceName, Timestamp)) AS service,
              count() AS spans,
              countIf(StatusCode = 'Error') AS errors,
              sumMap([toString(ServiceName)], [toUInt64(Duration)]) AS services
       FROM ${db}.otel_traces
       WHERE Environment = {env:String} AND ${RANGE} AND TraceId IN (SELECT TraceId FROM matched)
       GROUP BY TraceId
       HAVING ${having}
       ORDER BY min(Timestamp) DESC
       LIMIT {limit:UInt32}`
}

const traceSummary = (r: TraceSearchRow): TraceSummary => ({
  traceId: r.TraceId,
  start: nanosToIso(r.start),
  durationNs: Number(r.duration),
  rootName: r.root,
  rootService: r.service,
  spanCount: Number(r.spans),
  errorCount: Number(r.errors),
  serviceCount: r.services[0].length,
  services: Object.fromEntries(
    r.services[0].map((service, i) => [service, Number(r.services[1][i]) / 1e6]),
  ),
})

/** The `WITH` clause of the traces that match a search: one row for each trace. */
const tracesCte = (db: string, filters: string, having: string) => `WITH t AS (
         SELECT TraceId,
                ${TRACE_DURATION_NS} AS durationNs,
                durationNs / 1e6 AS ms,
                min(Timestamp) AS start,
                countIf(StatusCode = 'Error') > 0 AS failed,
                groupUniqArray(toString(ServiceName)) AS services,
                groupUniqArrayIf(ResourceAttributes['service.version'], ResourceAttributes['service.version'] != '') AS releases
         FROM ${db}.otel_traces
         WHERE Environment = {env:String} AND ${RANGE}
           AND TraceId IN (SELECT TraceId FROM ${db}.otel_traces
                           WHERE Environment = {env:String} AND ${RANGE} ${filters})
         GROUP BY TraceId
         HAVING ${having}
       )`

const traceHoursSql = (traces: string) => `${traces}
           SELECT toUnixTimestamp(toStartOfHour(start, 'UTC')) AS bucket,
                  count() AS traces, countIf(failed) AS errors
           FROM t
           GROUP BY bucket
           ORDER BY bucket
           LIMIT ${MAX_TRACE_HOURS + 1}`

const traceFacetsSql = (traces: string) => `${traces}
       SELECT count() AS n, countIf(failed) AS errors,
              sumMap(services, arrayMap(x -> toUInt64(1), services)) AS services,
              sumMap(releases, arrayMap(x -> toUInt64(1), releases)) AS releases,
              arraySort(groupArraySample(${MAX_FACET_DURATIONS}, 1)(ms)) AS sample,
              quantileExact(${NEAREST_RANK(0.5)})(ms) AS p50,
              quantileExact(${NEAREST_RANK(0.95)})(ms) AS p95,
              quantileExact(${NEAREST_RANK(0.99)})(ms) AS p99
       FROM t`

interface TraceHourRow {
  bucket: number
  traces: string
  errors: string
}

interface TraceFacetsRow {
  n: string
  errors: string
  services: [string[], string[]]
  releases: [string[], string[]]
  sample: number[]
  p50: number
  p95: number
  p99: number
}

/** The facets of a search from its summary row and its hours. No row, or no trace: no facets. */
function facetsOf(row: TraceFacetsRow | undefined, hours: TraceHourRow[]): TraceFacets {
  const n = Number(row?.n ?? 0)
  const counts = ([keys, values]: [string[], string[]]) =>
    Object.fromEntries(keys.map((key, i) => [key, Number(values[i])]))
  if (!row || n === 0) {
    return {
      services: {},
      status: { ok: 0, error: 0 },
      releases: {},
      durationsMs: [],
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      hours: [],
    }
  }
  return {
    hours: hours.map(h => ({
      bucket: Number(h.bucket),
      traces: Number(h.traces),
      errors: Number(h.errors),
    })),
    services: counts(row.services),
    status: { ok: n - Number(row.errors), error: Number(row.errors) },
    releases: counts(row.releases),
    durationsMs: row.sample.map(Number),
    p50Ms: Number(row.p50),
    p95Ms: Number(row.p95),
    p99Ms: Number(row.p99),
  }
}

interface SpanRow {
  nanos: string
  TraceId: string
  SpanId: string
  ParentSpanId: string
  SpanName: string
  SpanKind: string
  ServiceName: string
  Duration: string | number
  StatusCode: string
  StatusMessage: string
  SpanAttributes: Record<string, string>
  ResourceAttributes: Record<string, string>
}

interface LogRow {
  nanos: string
  TraceId: string
  SpanId: string
  SeverityText: string
  SeverityNumber: number
  ServiceName: string
  Body: string
  EventName: string
  LogAttributes: Record<string, string>
  ResourceAttributes: Record<string, string>
}

/** An ISO time as a ClickHouse `DateTime64(3)` value in UTC. */
const chTime = (iso: string) => iso.replace('T', ' ').replace(/Z$/, '')
/** A ClickHouse `DateTime64(3)` text in UTC as ISO 8601. */
const isoTime = (text: string) => `${text.replace(' ', 'T')}Z`
/** The column of the summary of a replay for each signal filter. */
const REPLAY_SIGNAL_COLUMNS = {
  error: 'errors',
  failed: 'failed',
  rage: 'rage',
  dead: 'dead',
} as const

/** The summary of each replay: one row for each `ReplayId`, from the summary columns only. */
const REPLAY_SUMMARY = `ReplayId,
  toString(min(toUnixTimestamp64Nano(Timestamp))) AS start,
  toString(max(toUnixTimestamp64Nano(Timestamp))) AS end,
  count() AS chunks,
  argMin(SessionId, Timestamp) AS session,
  argMin(UserId, Timestamp) AS user,
  argMin(AnonymousId, Timestamp) AS anonymous,
  argMin(Release, Timestamp) AS release,
  max(PageLoad) AS page,
  argMinIf(EntryUrl, Timestamp, EntryUrl != '') AS entry,
  argMinIf(UserAgent, Timestamp, UserAgent != '') AS agent,
  sum(ActiveMs) AS active,
  sum(Errors) AS errors,
  sum(FailedRequests) AS failed,
  sum(RageClicks) AS rage,
  sum(DeadClicks) AS dead,
  sum(ConsoleErrors) AS console`

interface ReplayRow {
  ReplayId: string
  start: string
  end: string
  chunks: string
  session: string
  user: string
  anonymous: string
  release: string
  page: string
  entry: string
  agent: string
  active: string
  errors: string
  failed: string
  rage: string
  dead: string
  console: string
}

const replaySummary = (r: ReplayRow): ReplaySummary => ({
  replayId: r.ReplayId,
  start: nanosToIso(r.start),
  end: nanosToIso(r.end),
  chunks: Number(r.chunks),
  sessionId: r.session,
  userId: r.user,
  anonymousId: r.anonymous,
  pageLoad: Number(r.page),
  entryUrl: r.entry,
  device: deviceName(r.agent),
  userAgent: r.agent,
  release: r.release,
  activeMs: Number(r.active),
  errors: Number(r.errors),
  failedRequests: Number(r.failed),
  rageClicks: Number(r.rage),
  deadClicks: Number(r.dead),
  consoleErrors: Number(r.console),
})

const logRecord = (r: LogRow): LogRecord => ({
  timestamp: nanosToIso(r.nanos),
  traceId: r.TraceId,
  spanId: r.SpanId,
  severityText: r.SeverityText,
  severityNumber: r.SeverityNumber,
  serviceName: r.ServiceName,
  body: r.Body,
  eventName: r.EventName,
  attributes: r.LogAttributes,
  resource: r.ResourceAttributes,
})

/** The SQL of a log search: each filter of the query that is set adds one condition. */
const logsSql = (
  db: string,
  query: LogQuery,
) => `SELECT toString(toUnixTimestamp64Nano(Timestamp)) AS nanos, TraceId, SpanId, SeverityText,
              SeverityNumber, ServiceName, Body, EventName, LogAttributes, ResourceAttributes
       FROM ${db}.otel_logs
       WHERE Environment = {env:String} AND ${RANGE}
         ${textFilters(query.q).sql}
         ${query.traceId === undefined ? '' : 'AND TraceId = {trace:String}'}
         ${query.spanId === undefined ? '' : 'AND SpanId = {span:String}'}
         ${query.codeFile === undefined ? '' : `AND ${FILE_MATCH}`}
         ${query.codeLine === undefined ? '' : 'AND CodeLine = {line:UInt32}'}
       ORDER BY Timestamp DESC
       LIMIT {limit:UInt32}`

/** The parameters of the filters of a log search. */
const logParams = (query: LogQuery) => ({
  ...textFilters(query.q).params,
  ...(query.traceId === undefined ? {} : { trace: query.traceId }),
  ...(query.spanId === undefined ? {} : { span: query.spanId }),
  ...(query.codeFile === undefined ? {} : fileParams(query.codeFile)),
  ...(query.codeLine === undefined ? {} : { line: query.codeLine }),
})

/** The parameters of the filters of a code query. */
const codeParams = (query: CodeQuery) => ({
  ...(query.release === undefined ? {} : { release: query.release }),
  ...(query.service === undefined ? {} : { service: query.service }),
  ...(query.file === undefined ? {} : fileParams(query.file)),
})

const issueWhere = () => `Environment = {env:String} AND ${RANGE} AND EventName = ''
         AND LogAttributes['${FINGERPRINT_ATTRIBUTE}'] != ''`

interface IssueRow {
  fingerprint: string
  type: string
  message: string
  count: string
  first: string
  last: string
  users: string
}

interface IssueReleaseRow {
  fingerprint: string
  release: string
  first: string
  last: string
}

const issueGroupsSql = (db: string, where: string) =>
  `SELECT LogAttributes['${FINGERPRINT_ATTRIBUTE}'] AS fingerprint,
                argMax(LogAttributes['exception.type'], Timestamp) AS type,
                argMax(LogAttributes['exception.message'], Timestamp) AS message,
                count() AS count,
                uniqExactIf(${IDENTITY}, ${HAS_IDENTITY}) AS users,
                toString(toUnixTimestamp64Nano(min(Timestamp))) AS first,
                toString(toUnixTimestamp64Nano(max(Timestamp))) AS last
         FROM ${db}.otel_logs
         WHERE ${where}
         GROUP BY fingerprint
         ORDER BY max(Timestamp) DESC`

const issueReleasesSql = (db: string, where: string) =>
  `SELECT LogAttributes['${FINGERPRINT_ATTRIBUTE}'] AS fingerprint,
                ResourceAttributes['service.version'] AS release,
                toString(toUnixTimestamp64Nano(min(Timestamp))) AS first,
                toString(toUnixTimestamp64Nano(max(Timestamp))) AS last
         FROM ${db}.otel_logs
         WHERE ${where} AND release != ''
         GROUP BY fingerprint, release
         ORDER BY min(Timestamp)`

/** An issue from its row, with the releases of its fingerprint. */
const issueGroup = (g: IssueRow, releases: IssueReleaseRow[]): IssueGroup => ({
  fingerprint: g.fingerprint,
  type: g.type,
  message: g.message,
  count: Number(g.count),
  firstSeen: nanosToIso(g.first),
  lastSeen: nanosToIso(g.last),
  users: Number(g.users) || null,
  releases: releases
    .filter(r => r.fingerprint === g.fingerprint)
    .map(r => ({
      release: r.release,
      firstSeen: nanosToIso(r.first),
      lastSeen: nanosToIso(r.last),
    })),
})

interface ConsentRow {
  At: string
  Subject: string
  Actor: string
  AnonymousId: string
  Choice: string
  Gpc: boolean
  Version: string
}

interface AliasRow {
  At: string
  AnonymousId: string
  Actor: string
}

const consentSql = (db: string) =>
  `SELECT toString(At) AS At, Subject, Actor, AnonymousId, Choice, Gpc, Version
         FROM ${db}.bd_consent_log
         WHERE Environment = {env:String} AND Subject IN {ids:Array(String)} ORDER BY At`

const aliasesSql = (db: string) =>
  `SELECT toString(At) AS At, AnonymousId, Actor FROM ${db}.bd_aliases FINAL
         WHERE Environment = {env:String}
           AND (AnonymousId IN {ids:Array(String)} OR Actor IN {ids:Array(String)}) ORDER BY At`

const subjectEventsSql = (db: string) =>
  `SELECT toString(toUnixTimestamp64Nano(Timestamp)) AS nanos, TraceId, SpanId, SeverityText,
                SeverityNumber, ServiceName, Body, EventName, LogAttributes, ResourceAttributes
         FROM ${db}.bd_events
         WHERE Environment = {env:String}
           AND (ActorId IN {ids:Array(String)} OR AnonymousId IN {ids:Array(String)})
         ORDER BY Timestamp`

const consentEntry = (environment: string, c: ConsentRow): ConsentEntry => ({
  environment,
  at: isoTime(c.At),
  subject: c.Subject,
  actor: c.Actor || null,
  anonymousId: c.AnonymousId || null,
  choice: JSON.parse(c.Choice) as ConsentEntry['choice'],
  gpc: c.Gpc,
  version: c.Version,
})

const EXPERIMENT_UNIT = `if(ActorId != '', ActorId, AnonymousId)`
const EXPERIMENT_POST = `m.Timestamp >= e.t AND m.Timestamp < e.t + toIntervalDay({days:UInt32})`
const EXPERIMENT_BEFORE = `m.Timestamp >= e.t - toIntervalDay({days:UInt32}) AND m.Timestamp < e.t`

/** The SQL of the units of an experiment: the first exposure, and the metric around it. */
function experimentSql(db: string, metric: ExperimentQuery['metric']): string {
  const unit = EXPERIMENT_UNIT
  const amount =
    metric.aggregate === 'sum' ? `toFloat64OrZero(m.LogAttributes[{property:String}])` : '1'
  const wrap = (sum: string) => (metric.aggregate === 'conversion' ? `toFloat64(${sum} > 0)` : sum)
  return `WITH e AS (
         SELECT ${unit} AS unit,
                argMin(LogAttributes['feature_flag.result.variant'], Timestamp) AS variant,
                min(Timestamp) AS t
         FROM ${db}.bd_events
         WHERE Environment = {env:String} AND EventName = 'feature_flag.evaluation'
           AND LogAttributes['feature_flag.key'] = {flag:String} AND ${unit} != ''
           AND Timestamp < fromUnixTimestamp64Nano({to:Int64})
         GROUP BY unit
         HAVING t >= fromUnixTimestamp64Nano({from:Int64})
       ),
       m AS (
         SELECT ${unit} AS unit, Timestamp, LogAttributes FROM ${db}.bd_events
         WHERE Environment = {env:String} AND EventName = {event:String}
       )
       SELECT e.unit AS unit, any(e.variant) AS variant,
              ${wrap(`sumIf(${amount}, ${EXPERIMENT_POST})`)} AS value,
              ${wrap(`sumIf(${amount}, ${EXPERIMENT_BEFORE})`)} AS pre
       FROM e LEFT JOIN m ON m.unit = e.unit
       GROUP BY e.unit
       ORDER BY e.unit`
}

/** The `HAVING` conditions of a replay search: its text, its signals and its minimum duration. */
const replayHaving = (query: ReplayQuery): string[] =>
  [
    query.q
      ? `(positionCaseInsensitiveUTF8(ReplayId, {q:String}) > 0 OR positionCaseInsensitiveUTF8(user, {q:String}) > 0
            OR positionCaseInsensitiveUTF8(anonymous, {q:String}) > 0 OR positionCaseInsensitiveUTF8(entry, {q:String}) > 0)`
      : '',
    ...(query.signals ?? []).map(signal => `${REPLAY_SIGNAL_COLUMNS[signal]} > 0`),
    query.minDurationMs === undefined
      ? ''
      : `(max(Timestamp) - min(Timestamp)) * 1000 >= {min:UInt64}`,
  ].filter(Boolean)

// Only the summary columns: no Body and no LogAttributes (NFR-5 of the replay PRD).
const replaysSql = (db: string, having: string[]) => `SELECT ${REPLAY_SUMMARY}
       FROM ${db}.bd_replays
       WHERE Environment = {env:String} AND ${RANGE}
       GROUP BY ReplayId
       ${having.length ? `HAVING ${having.join(' AND ')}` : ''}
       ORDER BY min(Timestamp) DESC`

const replayCountSql = (db: string) => `SELECT uniqExact(ReplayId) AS n,
              uniqExact(if(SessionId != '', SessionId, concat('replay:', ReplayId))) AS s
       FROM ${db}.bd_replays
       WHERE Environment = {env:String} AND ${RANGE}`

interface AlertValue {
  v: number | null
}

const alertErrorsSql = (db: string) => `SELECT count() AS n FROM ${db}.otel_logs
         WHERE Environment = {env:String} AND ${RANGE} AND EventName = ''
           AND LogAttributes['${FINGERPRINT_ATTRIBUTE}'] != ''`

// The nearest rank: the value at place ceil(q * n) of the sorted values (arrays are 1-based).
const alertRank = (values: string, q: number) =>
  `if(count() = 0, NULL, arraySort(groupArray(${values}))[toUInt64(greatest(ceil(${q} * count()), 1))])`

const alertVitalSql = (db: string) =>
  `SELECT ${alertRank("toFloat64OrZero(LogAttributes['web_vital.value'])", 0.75)} AS v
             FROM ${db}.otel_logs
             WHERE Environment = {env:String} AND ${RANGE} AND EventName = ''
               AND LogAttributes['benchdog.kind'] = 'web_vital'
               AND LogAttributes['web_vital.name'] = {name:String}`

const alertLatencySql = (db: string, span: string | undefined) =>
  `SELECT ${alertRank('Duration / 1e6', 0.95)} AS v
             FROM ${db}.otel_traces
             WHERE Environment = {env:String} AND ${RANGE}
               ${span === undefined ? '' : 'AND SpanName = {span:String}'}`

/** The {@link ObserveStore} on the Benchdog ClickHouse schema. */
export class ClickHouseObserveStore implements ObserveStore, PrivacyStore, SourceMapStore {
  readonly client: ClickHouseClient

  constructor(options: ClickHouseOptions | ClickHouseClient) {
    this.client = options instanceof ClickHouseClient ? options : new ClickHouseClient(options)
  }

  private get db(): string {
    return this.client.database
  }

  async eventCounts(environment: string, query: EventCountQuery): Promise<EventCount[]> {
    const start = query.interval === 'hour' ? 'toStartOfHour' : 'toStartOfDay'
    const rows = await this.client.query<{ name: string; bucket: number; count: string }>(
      `SELECT EventName AS name, toUnixTimestamp(${start}(Timestamp, 'UTC')) AS bucket, count() AS count
       FROM ${this.db}.bd_events
       WHERE Environment = {env:String} AND ${RANGE}
         ${query.name === undefined ? '' : 'AND EventName = {name:String}'}
       GROUP BY name, bucket
       ORDER BY bucket, name`,
      {
        env: environment,
        ...rangeParams(query),
        ...(query.name === undefined ? {} : { name: query.name }),
      },
    )
    return rows.map(r => ({
      name: r.name,
      bucket: new Date(r.bucket * 1000).toISOString(),
      count: Number(r.count),
    }))
  }

  async eventUsers(environment: string, range: TimeRange): Promise<EventUsers[]> {
    // uniqExact, not uniq: the memory store gives the same number (DEC-10).
    const rows = await this.client.query<{ name: string; users: string }>(
      `SELECT name, users FROM (
         SELECT EventName AS name,
                uniqExactIf(if(ActorId != '', ActorId, AnonymousId),
                            ActorId != '' OR AnonymousId != '') AS users
         FROM ${this.db}.bd_events
         WHERE Environment = {env:String} AND ${RANGE}
         GROUP BY name
         ORDER BY count() DESC, name
         LIMIT ${MAX_EVENT_USER_NAMES})
       ORDER BY name`,
      { env: environment, ...rangeParams(range) },
    )
    return rows.map(r => ({ name: r.name, users: Number(r.users) || null }))
  }

  async exposureCounts(environment: string, range: TimeRange): Promise<ExposureCount[]> {
    const exposures = `Environment = {env:String} AND EventName = 'feature_flag.evaluation'
         AND ${RANGE} AND LogAttributes['feature_flag.key'] != ''`
    const rows = await this.client.query<{ flag: string; bucket: number; count: string }>(
      `SELECT LogAttributes['feature_flag.key'] AS flag,
              toUnixTimestamp(toStartOfHour(Timestamp, 'UTC')) AS bucket, count() AS count
       FROM ${this.db}.bd_events
       WHERE ${exposures}
         AND flag IN (SELECT LogAttributes['feature_flag.key'] AS f FROM ${this.db}.bd_events
                      WHERE ${exposures}
                      GROUP BY f ORDER BY count() DESC, f LIMIT ${MAX_EXPOSURE_FLAGS})
       GROUP BY flag, bucket
       ORDER BY flag, bucket`,
      { env: environment, ...rangeParams(range) },
    )
    return rows.map(r => ({ flag: r.flag, bucket: Number(r.bucket), count: Number(r.count) }))
  }

  async rejectCounts(environment: string, range: TimeRange): Promise<RejectCount[]> {
    const rows = await this.client.query<{ name: string; reason: string; count: string }>(
      `SELECT EventName AS name, Reason AS reason, count() AS count
       FROM ${this.db}.bd_event_rejects
       WHERE Environment = {env:String} AND ${RANGE}
       GROUP BY name, reason
       ORDER BY name, reason`,
      { env: environment, ...rangeParams(range) },
    )
    return rows.map(r => ({ name: r.name, reason: r.reason, count: Number(r.count) }))
  }

  async trace(environment: string, traceId: string): Promise<SpanRecord[]> {
    const rows = await this.client.query<SpanRow>(
      `WITH (SELECT (min(Start), max(End)) FROM ${this.db}.otel_traces_trace_id_ts WHERE TraceId = {trace:String}) AS bounds
       SELECT toString(toUnixTimestamp64Nano(Timestamp)) AS nanos, TraceId, SpanId, ParentSpanId,
              SpanName, SpanKind, ServiceName, Duration, StatusCode, StatusMessage,
              SpanAttributes, ResourceAttributes
       FROM ${this.db}.otel_traces
       WHERE TraceId = {trace:String} AND Environment = {env:String}
         AND toDateTime(Timestamp) >= bounds.1 AND toDateTime(Timestamp) <= bounds.2
       ORDER BY Timestamp, SpanId`,
      { env: environment, trace: traceId },
    )
    return rows.map(r => ({
      timestamp: nanosToIso(r.nanos),
      traceId: r.TraceId,
      spanId: r.SpanId,
      parentSpanId: r.ParentSpanId,
      name: r.SpanName,
      kind: r.SpanKind,
      serviceName: r.ServiceName,
      durationNs: Number(r.Duration),
      statusCode: r.StatusCode,
      statusMessage: r.StatusMessage,
      attributes: r.SpanAttributes,
      resource: r.ResourceAttributes,
    }))
  }

  async logs(environment: string, query: LogQuery): Promise<LogRecord[]> {
    const rows = await this.client.query<LogRow>(logsSql(this.db, query), {
      env: environment,
      ...rangeParams(query),
      limit: query.limit,
      ...logParams(query),
    })
    return rows.map(logRecord)
  }

  /** The filters and the parameters of a code query on a table with `CodeFile` (schema 007). */
  private codeWhere(environment: string, query: CodeQuery, attributes: string) {
    const where = [
      `Environment = {env:String} AND ${RANGE} AND CodeFile != ''`,
      query.release === undefined
        ? ''
        : `AND ResourceAttributes['service.version'] = {release:String}`,
      query.service === undefined ? '' : 'AND ServiceName = {service:String}',
      query.file === undefined ? '' : `AND ${FILE_MATCH}`,
      attributes === 'LogAttributes' ? "AND EventName = ''" : '',
    ].join(' ')
    const params = { env: environment, ...rangeParams(query), ...codeParams(query) }
    return { where, params }
  }

  // shortcut: with no file, the list reads the code columns of each span and record in the range
  // (1.5 s at p95 for 50 million spans on 4 cores). Upgrade to the rollup table of DEC-7 when the
  // file list is too slow in a real deployment.
  async codeFiles(environment: string, query: CodeQuery): Promise<CodeFile[]> {
    const spans = this.codeWhere(environment, query, 'SpanAttributes')
    const logs = this.codeWhere(environment, query, 'LogAttributes')
    const [spanRows, logRows] = await Promise.all([
      this.client.query<{ file: string; service: string; spans: string }>(
        `SELECT CodeFile AS file, ServiceName AS service, count() AS spans
         FROM ${this.db}.otel_traces WHERE ${spans.where}
         GROUP BY file, service`,
        spans.params,
      ),
      this.client.query<{ file: string; service: string; errors: string; logs: string }>(
        `SELECT CodeFile AS file, ServiceName AS service,
                countIf(LogAttributes['${FINGERPRINT_ATTRIBUTE}'] != '') AS errors,
                countIf(LogAttributes['${FINGERPRINT_ATTRIBUTE}'] = '') AS logs
         FROM ${this.db}.otel_logs WHERE ${logs.where}
         GROUP BY file, service`,
        logs.params,
      ),
    ])
    const files = new Map<string, CodeFile>()
    const fileOf = (file: string, service: string) => {
      const key = `${file}\n${service}`
      const found = files.get(key) ?? { file, service, spans: 0, errors: 0, logs: 0 }
      files.set(key, found)
      return found
    }
    for (const r of spanRows) fileOf(r.file, r.service).spans += Number(r.spans)
    for (const r of logRows) {
      const file = fileOf(r.file, r.service)
      file.errors += Number(r.errors)
      file.logs += Number(r.logs)
    }
    return [...files.values()].sort(byErrorsAndSpans).slice(0, MAX_CODE_FILES)
  }

  async codeLines(environment: string, query: CodeQuery & { file: string }): Promise<CodeLine[]> {
    const spans = this.codeWhere(environment, query, 'SpanAttributes')
    const logs = this.codeWhere(environment, query, 'LogAttributes')
    const [spanRows, logRows] = await Promise.all([
      this.client.query<SpanLineRow>(codeSpanLinesSql(this.db, spans.where), spans.params),
      this.client.query<LogLineRow>(codeLogLinesSql(this.db, logs.where), logs.params),
    ])
    const lines = new Map<number, LineAcc>()
    for (const r of spanRows) {
      const line = lineAcc(lines, r)
      line.spans = Number(r.spans)
      line.p95Ms = Number(r.p95)
    }
    return finishLines(lines, addLogRows(lines, logRows))
  }

  async traceFacets(environment: string, query: TraceQuery): Promise<TraceFacets> {
    const { filters, having, params } = traceFilters(this.db, query)
    const traces = tracesCte(this.db, filters, having)
    const values = { env: environment, ...rangeParams(query), ...params }
    // The traces by the hour of their first span (DEC-4 of the console API data PRD): one more
    // SELECT on the same traces, so the hours and the facets have the same search. A range of 168
    // hours that does not start on the hour touches 169 hours.
    const hours = hasTraceHours(query)
      ? await this.client.query<TraceHourRow>(traceHoursSql(traces), values)
      : []
    const [row] = await this.client.query<TraceFacetsRow>(traceFacetsSql(traces), values)
    return facetsOf(row, hours)
  }

  async recordConsent(entry: ConsentEntry): Promise<void> {
    await this.client.insert('bd_consent_log', [
      {
        Environment: entry.environment,
        At: chTime(entry.at),
        Subject: entry.subject,
        Actor: entry.actor ?? '',
        AnonymousId: entry.anonymousId ?? '',
        Choice: JSON.stringify(entry.choice),
        Gpc: entry.gpc,
        Version: entry.version,
      },
    ])
  }

  async alias(entry: AliasEntry): Promise<void> {
    await this.client.insert('bd_aliases', [
      {
        Environment: entry.environment,
        At: chTime(entry.at),
        AnonymousId: entry.anonymousId,
        Actor: entry.actor,
      },
    ])
  }

  /** The subject, and the ids that an alias links to it (one step each way). */
  private async ids(environment: string, subject: string): Promise<string[]> {
    const rows = await this.client.query<{ AnonymousId: string; Actor: string }>(
      `SELECT AnonymousId, Actor FROM ${this.db}.bd_aliases FINAL
       WHERE Environment = {env:String} AND (AnonymousId = {id:String} OR Actor = {id:String})`,
      { env: environment, id: subject },
    )
    return [...new Set([subject, ...rows.flatMap(r => [r.AnonymousId, r.Actor])])].sort()
  }

  async exportSubject(environment: string, subject: string): Promise<SubjectExport> {
    const ids = await this.ids(environment, subject)
    const params = { env: environment, ids }
    const [consent, aliases, events] = await Promise.all([
      this.client.query<ConsentRow>(consentSql(this.db), params),
      this.client.query<AliasRow>(aliasesSql(this.db), params),
      this.client.query<LogRow>(subjectEventsSql(this.db), params),
    ])
    return {
      subject,
      ids,
      consent: consent.map(c => consentEntry(environment, c)),
      aliases: aliases.map(a => ({
        environment,
        at: isoTime(a.At),
        anonymousId: a.AnonymousId,
        actor: a.Actor,
      })),
      events: events.map(logRecord),
    }
  }

  async deleteSubject(environment: string, subject: string): Promise<void> {
    const ids = await this.ids(environment, subject)
    const params = { env: environment, ids }
    const where = (map: string) =>
      `Environment = {env:String} AND (${map}['user.id'] IN {ids:Array(String)} OR ${map}['benchdog.anonymous_id'] IN {ids:Array(String)})`
    for (const [table, map] of [
      ['bd_events', 'LogAttributes'],
      ['bd_event_rejects', 'LogAttributes'],
      ['bd_replays', 'LogAttributes'],
      ['otel_logs', 'LogAttributes'],
      ['otel_traces', 'SpanAttributes'],
    ] as const) {
      await this.client.exec(`DELETE FROM ${this.db}.${table} WHERE ${where(map)}`, params)
    }
    await this.client.exec(
      `DELETE FROM ${this.db}.bd_consent_log WHERE Environment = {env:String} AND Subject IN {ids:Array(String)}`,
      params,
    )
    await this.client.exec(
      `DELETE FROM ${this.db}.bd_aliases WHERE Environment = {env:String}
       AND (AnonymousId IN {ids:Array(String)} OR Actor IN {ids:Array(String)})`,
      params,
    )
  }

  async experimentUnits(environment: string, query: ExperimentQuery): Promise<ExperimentUnit[]> {
    const { metric } = query
    const rows = await this.client.query<{
      unit: string
      variant: string
      value: number
      pre: number
    }>(experimentSql(this.db, metric), {
      env: environment,
      flag: query.flag,
      event: metric.event,
      days: metric.windowDays,
      ...rangeParams(query),
      ...(metric.aggregate === 'sum' ? { property: metric.property ?? '' } : {}),
    })
    return rows.map(r => ({
      unit: r.unit,
      variant: r.variant,
      value: Number(r.value),
      pre: Number(r.pre),
    }))
  }

  async issues(environment: string, range: TimeRange): Promise<IssueGroup[]> {
    const where = issueWhere()
    const params = { env: environment, ...rangeParams(range) }
    const [groups, releases] = await Promise.all([
      this.client.query<IssueRow>(issueGroupsSql(this.db, where), params),
      this.client.query<IssueReleaseRow>(issueReleasesSql(this.db, where), params),
    ])
    return groups.map(g => issueGroup(g, releases))
  }

  async issueHours(environment: string, range: TimeRange): Promise<IssueHour[]> {
    const where = issueWhere()
    const rows = await this.client.query<{ fingerprint: string; bucket: number; count: string }>(
      `SELECT LogAttributes['${FINGERPRINT_ATTRIBUTE}'] AS fingerprint,
              toUnixTimestamp(toStartOfHour(Timestamp, 'UTC')) AS bucket, count() AS count
       FROM ${this.db}.otel_logs
       WHERE ${where}
         AND fingerprint IN (SELECT LogAttributes['${FINGERPRINT_ATTRIBUTE}'] AS f
                             FROM ${this.db}.otel_logs WHERE ${where}
                             GROUP BY f ORDER BY max(Timestamp) DESC, f
                             LIMIT ${MAX_ISSUE_HOUR_ISSUES})
       GROUP BY fingerprint, bucket
       ORDER BY fingerprint, bucket`,
      { env: environment, ...rangeParams(range) },
    )
    return rows.map(r => ({
      fingerprint: r.fingerprint,
      bucket: Number(r.bucket),
      count: Number(r.count),
    }))
  }

  async issueBrowsers(environment: string, query: IssueBrowserQuery): Promise<BrowserCount[]> {
    const rows = await this.client.query<{ browser: string; count: string }>(
      `SELECT trim(concat(LogAttributes['user_agent.name'], ' ',
                          LogAttributes['user_agent.version'])) AS browser,
              count() AS count
       FROM ${this.db}.otel_logs
       WHERE Environment = {env:String} AND ${RANGE} AND EventName = ''
         AND LogAttributes['${FINGERPRINT_ATTRIBUTE}'] = {fingerprint:String}
         AND LogAttributes['user_agent.name'] != ''
       GROUP BY browser
       ORDER BY count DESC, browser
       LIMIT ${MAX_ISSUE_BROWSERS}`,
      { env: environment, fingerprint: query.fingerprint, ...rangeParams(query) },
    )
    return rows.map(r => ({ browser: r.browser, count: Number(r.count) }))
  }

  async issueEvents(environment: string, query: IssueEventQuery): Promise<LogRecord[]> {
    const rows = await this.client.query<LogRow>(
      `SELECT toString(toUnixTimestamp64Nano(Timestamp)) AS nanos, TraceId, SpanId, SeverityText,
              SeverityNumber, ServiceName, Body, EventName, LogAttributes, ResourceAttributes
       FROM ${this.db}.otel_logs
       WHERE Environment = {env:String} AND ${RANGE} AND EventName = ''
         AND LogAttributes['${FINGERPRINT_ATTRIBUTE}'] = {print:String}
       ORDER BY Timestamp DESC
       LIMIT {limit:UInt32}`,
      { env: environment, ...rangeParams(query), print: query.fingerprint, limit: query.limit },
    )
    return rows.map(logRecord)
  }

  async searchTraces(environment: string, query: TraceQuery): Promise<TraceSummary[]> {
    const { filters, having, params } = traceFilters(this.db, query)
    const rows = await this.client.query<TraceSearchRow>(
      searchTracesSql(this.db, query, { filters, having }),
      {
        env: environment,
        ...rangeParams(query),
        limit: query.limit,
        ...params,
      },
    )
    return rows.map(traceSummary)
  }

  async aiUsage(environment: string, range: TimeRange): Promise<AiModelUsage[]> {
    const a = (key: string) => `SpanAttributes['${key}']`
    const rows = await this.client.query<{
      provider: string
      model: string
      calls: string
      errors: string
      input: string
      output: string
      cost: number
      mean: number
    }>(
      `SELECT if(${a('gen_ai.provider.name')} != '', ${a('gen_ai.provider.name')}, ${a('gen_ai.system')}) AS provider,
              if(${a('gen_ai.response.model')} != '', ${a('gen_ai.response.model')}, ${a('gen_ai.request.model')}) AS model,
              count() AS calls,
              countIf(StatusCode = 'Error') AS errors,
              sum(toUInt64OrZero(${a('gen_ai.usage.input_tokens')})) AS input,
              sum(toUInt64OrZero(${a('gen_ai.usage.output_tokens')})) AS output,
              sum(toFloat64OrZero(${a('benchdog.gen_ai.cost_usd')})) AS cost,
              avg(Duration) AS mean
       FROM ${this.db}.otel_traces
       WHERE Environment = {env:String} AND ${RANGE}
         AND (${a('gen_ai.operation.name')} != '' OR ${a('gen_ai.request.model')} != '')
       GROUP BY provider, model
       ORDER BY calls DESC, model`,
      { env: environment, ...rangeParams(range) },
    )
    return rows.map(r => ({
      provider: r.provider,
      model: r.model,
      calls: Number(r.calls),
      errors: Number(r.errors),
      inputTokens: Number(r.input),
      outputTokens: Number(r.output),
      costUsd: Number(r.cost),
      meanDurationNs: Number(r.mean),
    }))
  }

  async replays(environment: string, query: ReplayQuery): Promise<ReplayList> {
    const params = {
      env: environment,
      ...rangeParams(query),
      q: query.q ?? '',
      min: query.minDurationMs ?? 0,
    }
    const rows = await this.client.query<ReplayRow>(
      replaysSql(this.db, replayHaving(query)),
      params,
    )
    const [count] = await this.client.query<{ n: string; s: string }>(
      replayCountSql(this.db),
      params,
    )
    return {
      replays: rows.map(replaySummary),
      total: Number(count?.n ?? 0),
      sessions: Number(count?.s ?? 0),
    }
  }

  async replayMeta(environment: string, replayId: string): Promise<ReplayMeta | null> {
    const [row] = await this.client.query<ReplayRow>(
      `SELECT ${REPLAY_SUMMARY} FROM ${this.db}.bd_replays
       WHERE Environment = {env:String} AND ReplayId = {replay:String}
       GROUP BY ReplayId`,
      { env: environment, replay: replayId },
    )
    if (!row) return null
    const replay = replaySummary(row)
    const loads = replay.sessionId
      ? await this.client.query<{ ReplayId: string; page: string; entry: string }>(
          `SELECT ReplayId, max(PageLoad) AS page, argMinIf(EntryUrl, Timestamp, EntryUrl != '') AS entry
           FROM ${this.db}.bd_replays
           WHERE Environment = {env:String} AND SessionId = {session:String}
           GROUP BY ReplayId
           ORDER BY page, ReplayId`,
          { env: environment, session: replay.sessionId },
        )
      : []
    return {
      sessionId: replay.sessionId,
      pageLoad: replay.pageLoad,
      pageLoads: loads.map(l => ({
        replayId: l.ReplayId,
        pageLoad: Number(l.page),
        entryUrl: l.entry,
      })),
      userId: replay.userId,
      anonymousId: replay.anonymousId,
      device: replay.device,
      userAgent: replay.userAgent,
      release: replay.release,
    }
  }

  async replayErrors(environment: string, query: ReplayErrorQuery): Promise<LogRecord[]> {
    const rows = await this.client.query<LogRow>(
      `SELECT toString(toUnixTimestamp64Nano(Timestamp)) AS nanos, TraceId, SpanId, SeverityText,
              SeverityNumber, ServiceName, Body, EventName, LogAttributes, ResourceAttributes
       FROM ${this.db}.otel_logs
       WHERE Environment = {env:String} AND ${RANGE} AND EventName = ''
         AND LogAttributes['${REPLAY_ID_ATTRIBUTE}'] = {replay:String}
         AND LogAttributes['${FINGERPRINT_ATTRIBUTE}'] != ''
       ORDER BY Timestamp`,
      { env: environment, ...rangeParams(query), replay: query.replayId },
    )
    return rows.map(logRecord)
  }

  async replayTraces(environment: string, query: ReplayErrorQuery): Promise<string[]> {
    const rows = await this.client.query<{ TraceId: string }>(
      `SELECT DISTINCT TraceId FROM ${this.db}.otel_traces
       WHERE Environment = {env:String} AND ${RANGE}
         AND SpanAttributes['${REPLAY_ID_ATTRIBUTE}'] = {replay:String}
       ORDER BY TraceId`,
      { env: environment, ...rangeParams(query), replay: query.replayId },
    )
    return rows.map(r => r.TraceId)
  }

  async replayChunks(environment: string, replayId: string): Promise<ReplayChunk[]> {
    const rows = await this.client.query<{ Seq: number; nanos: string; Body: string }>(
      `SELECT Seq, toString(toUnixTimestamp64Nano(Timestamp)) AS nanos, Body
       FROM ${this.db}.bd_replays
       WHERE Environment = {env:String} AND ReplayId = {replay:String}
       ORDER BY Seq`,
      { env: environment, replay: replayId },
    )
    return rows.map(r => ({ seq: Number(r.Seq), timestamp: nanosToIso(r.nanos), events: r.Body }))
  }

  async alertMetric(
    environment: string,
    range: TimeRange,
    metric: AlertMetric,
  ): Promise<number | null> {
    const params = { env: environment, ...rangeParams(range) }
    if (metric.kind === 'errors') {
      const [row] = await this.client.query<{ n: string }>(alertErrorsSql(this.db), params)
      return Number(row?.n ?? 0)
    }
    const [row] =
      metric.kind === 'vital'
        ? await this.client.query<AlertValue>(alertVitalSql(this.db), {
            ...params,
            name: metric.name,
          })
        : await this.client.query<AlertValue>(alertLatencySql(this.db, metric.span), {
            ...params,
            ...(metric.span === undefined ? {} : { span: metric.span }),
          })
    return row?.v === null || row?.v === undefined ? null : Number(row.v)
  }

  async putSourceMap(environment: string, map: SourceMap): Promise<void> {
    await this.client.insert('bd_sourcemaps', [
      {
        Environment: environment,
        Release: map.release,
        File: map.file,
        Map: map.map,
        UploadedAt: chTime(map.uploadedAt),
      },
    ])
  }

  async sourceMaps(environment: string, release: string): Promise<SourceMap[]> {
    const rows = await this.client.query<{ File: string; Map: string; at: string }>(
      `SELECT File, Map, toString(UploadedAt) AS at FROM ${this.db}.bd_sourcemaps FINAL
       WHERE Environment = {env:String} AND Release = {release:String}
       ORDER BY File`,
      { env: environment, release },
    )
    return rows.map(r => ({ release, file: r.File, map: r.Map, uploadedAt: isoTime(r.at) }))
  }

  async sourceMapReleases(environment: string): Promise<SourceMapRelease[]> {
    const rows = await this.client.query<{ Release: string; files: string[]; at: string }>(
      `SELECT Release, groupArray(File) AS files, toString(max(UploadedAt)) AS at
       FROM ${this.db}.bd_sourcemaps FINAL
       WHERE Environment = {env:String}
       GROUP BY Release
       ORDER BY max(UploadedAt) DESC`,
      { env: environment },
    )
    return rows.map(r => ({ release: r.Release, files: r.files, uploadedAt: isoTime(r.at) }))
  }
}

/** The readers of the rows of `bd_config`: each one sets its part of the config from the JSON. */
const CONFIG_READERS = new Map<string, (config: ObserveConfig, json: string) => void>(
  Object.entries({
    experiments: (config, json) => {
      config.experiments = JSON.parse(json) as ObserveConfig['experiments']
    },
    issues: (config, json) => {
      config.issues = JSON.parse(json) as ObserveConfig['issues']
    },
    alerts: (config, json) => {
      config.alerts = JSON.parse(json) as ObserveConfig['alerts']
    },
    rules: (config, json) => {
      config.rules = JSON.parse(json) as ObserveConfig['rules']
    },
    events: (config, json) => {
      config.events = JSON.parse(json) as ObserveConfig['events']
    },
    releases: (config, json) => {
      config.releases = JSON.parse(json) as ObserveConfig['releases']
    },
  }),
)

/** The part of the config (and its row `Kind` in `bd_config`) that each kind of change writes. */
const CONFIG_KIND_OF_CHANGE: Partial<Record<ObserveConfigChange['kind'], keyof ObserveConfig>> = {
  rules: 'rules',
  events: 'events',
  issue: 'issues',
  experiment: 'experiments',
  release: 'releases',
  alertRule: 'alerts',
  alertChannel: 'alerts',
  alertState: 'alerts',
}

/** The row `Kind` of a change, or `undefined` for a change that writes no config. */
function configKindOf(kind: unknown): keyof ObserveConfig | undefined {
  if (kind === 'subjectDeleted' || kind === 'subjectExported' || kind === 'sourceMap') {
    return undefined
  }
  if (typeof kind === 'string' && Object.hasOwn(CONFIG_KIND_OF_CHANGE, kind)) {
    return CONFIG_KIND_OF_CHANGE[kind as ObserveConfigChange['kind']]
  }
  return 'alerts'
}

/**
 * The {@link ObserveConfigStore} in ClickHouse: `bd_config` and `bd_config_audit`.
 * shortcut: two writers at the same time can give two entries the same `seq`, because ClickHouse
 * has no transactions. Upgrade with a Keeper lock, or keep the config in the flag store database.
 */
export class ClickHouseObserveConfigStore implements ObserveConfigStore {
  readonly client: ClickHouseClient

  constructor(options: ClickHouseOptions | ClickHouseClient) {
    this.client = options instanceof ClickHouseClient ? options : new ClickHouseClient(options)
  }

  async load(environment: string): Promise<ObserveConfig> {
    const rows = await this.client.query<{ Kind: string; Value: string }>(
      `SELECT Kind, Value FROM ${this.client.database}.bd_config FINAL WHERE Environment = {env:String}`,
      { env: environment },
    )
    const config: ObserveConfig = {
      rules: {},
      events: null,
      experiments: [],
      issues: [],
      alerts: { rules: [], channels: [], active: {} },
      releases: [],
    }
    for (const row of rows) CONFIG_READERS.get(row.Kind)?.(config, row.Value)
    return config
  }

  async write(
    environment: string,
    change: ObserveConfigChange,
    audit: AuditInput,
  ): Promise<ObserveAuditEntry> {
    const [config, [last]] = await Promise.all([
      this.load(environment),
      this.client.query<{ seq: string }>(
        `SELECT max(Seq) AS seq FROM ${this.client.database}.bd_config_audit WHERE Environment = {env:String}`,
        { env: environment },
      ),
    ])
    const entry = observeAuditEntry(environment, config, change, audit, Number(last?.seq ?? 0) + 1)
    const next = applyObserveChange(config, change)
    await this.client.insert('bd_config_audit', [
      { Environment: environment, Seq: entry.seq, Entry: JSON.stringify(entry) },
    ])
    // The audit entries of a source map, a subject delete and a subject export change no config.
    // A kind that the table does not own gives `alerts`, as before (also a name of Object.prototype).
    const kind = configKindOf(change.kind)
    if (kind) {
      await this.client.insert('bd_config', [
        {
          Environment: environment,
          Kind: kind,
          Value: JSON.stringify(next[kind]),
          Version: entry.seq,
        },
      ])
    }
    return entry
  }

  async auditLog(environment: string): Promise<ObserveAuditEntry[]> {
    const rows = await this.client.query<{ Entry: string }>(
      `SELECT Entry FROM ${this.client.database}.bd_config_audit WHERE Environment = {env:String} ORDER BY Seq`,
      { env: environment },
    )
    return rows.map(r => JSON.parse(r.Entry) as ObserveAuditEntry)
  }
}
