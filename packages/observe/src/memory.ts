import {
  EXPOSURE_EVENT,
  FINGERPRINT_ATTRIBUTE,
  REJECT_ATTRIBUTE,
  REPLAY_EVENT,
  FRAMES_ATTRIBUTE,
  MAX_CODE_FILES,
  MAX_CODE_LINES,
  MAX_EVENT_USER_NAMES,
  MAX_EXPOSURE_FLAGS,
  MAX_ISSUE_BROWSERS,
  MAX_ISSUE_HOUR_ISSUES,
  REPLAY_ID_ATTRIBUTE,
  codeOrigin,
  hasTraceHours,
  deviceName,
  recordCode,
} from '@benchdog-ts/core'
import type {
  CodeFile,
  CodeLine,
  CodeOrigin,
  CodeQuery,
  TraceFacets,
  TraceHour,
  EventCount,
  EventCountQuery,
  EventUsers,
  ExposureCount,
  LogQuery,
  LogRecord,
  ObserveStore,
  PrivacyStore,
  RejectCount,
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
  SourceMap,
  SourceMapRelease,
  SourceMapStore,
  SpanRecord,
  TimeRange,
} from '@benchdog-ts/core'

import {
  ENVIRONMENT_ATTRIBUTE,
  SPAN_KINDS,
  STATUS_CODES,
  isoToNanos,
  nanosToIso,
  otlpAttributes,
  otlpString,
} from './otlp.js'
import type { OtlpLogRecord, OtlpLogsRequest, OtlpSpan, OtlpTracesRequest } from './otlp.js'
import { byErrorsAndSpans, durationSample, fileMatches, lineContext } from './code.js'

interface Row<T> {
  environment: string
  nanos: bigint
  record: T
}

/** `true` when a replay summary passes each filter of the query (not the range). */
const replayMatches = (r: ReplaySummary, query: ReplayQuery): boolean => {
  const q = query.q?.toLowerCase()
  if (
    q &&
    ![r.replayId, r.userId, r.anonymousId, r.entryUrl].some(v => v.toLowerCase().includes(q))
  )
    return false
  const has = { error: r.errors, failed: r.failedRequests, rage: r.rageClicks, dead: r.deadClicks }
  if ((query.signals ?? []).some(signal => has[signal] === 0)) return false
  const duration = Date.parse(r.end) - Date.parse(r.start)
  return query.minDurationMs === undefined || duration >= query.minDurationMs
}

const inRange = (nanos: bigint, query: { from: string; to: string }) =>
  nanos >= isoToNanos(query.from) && nanos < isoToNanos(query.to)

/** The nearest-rank quantile: the value at place `ceil(q * n)` (from 1), or `null` for none. */
const nearestRank = (values: number[], q: number): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(Math.ceil(q * sorted.length), 1) - 1]!
}

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** `true` when the code has the file (as {@link fileMatches}) and the line, when they are given. */
const codeIs = (code: CodeOrigin | null, file?: string, line?: number): boolean =>
  (file === undefined || (code !== null && fileMatches(code.file, file))) &&
  (line === undefined || code?.line === line)

const byNanos = <T>(a: Row<T>, b: Row<T>) => (a.nanos < b.nanos ? -1 : a.nanos > b.nanos ? 1 : 0)

/** One line of a file while {@link MemoryObserveStore.codeLines} adds its records. */
interface LineTotals {
  durationsMs: number[]
  errors: number
  issues: Map<string, number>
  logs: Record<string, number>
  newest: bigint
  fn: string
  service: string
  trace?: { nanos: bigint; id: string }
  replay?: { nanos: bigint; id: string }
  error?: { nanos: bigint; frames: string | undefined; file: string }
}

/** `true` when a log record passes the filters of a log search (not the range). */
const logMatches = (record: LogRecord, query: LogQuery, text: string | undefined): boolean =>
  (text === undefined || record.body.toLowerCase().includes(text)) &&
  (query.traceId === undefined || record.traceId === query.traceId) &&
  (query.spanId === undefined || record.spanId === query.spanId) &&
  codeIs(recordCode(record.attributes), query.codeFile, query.codeLine)

const orEmpty = (value: string | undefined): string => value ?? ''

/** The row of an OTLP log record. */
function logRow(log: OtlpLogRecord, resourceMap: Record<string, string>): Row<LogRecord> {
  const nanos = BigInt(log.timeUnixNano ?? log.observedTimeUnixNano ?? 0)
  // Read the attributes before the time is written: the error of a bad record is the same as before.
  const attributes = otlpAttributes(log.attributes)
  return {
    environment: orEmpty(resourceMap[ENVIRONMENT_ATTRIBUTE]),
    nanos,
    record: {
      timestamp: nanosToIso(nanos),
      traceId: orEmpty(log.traceId),
      spanId: orEmpty(log.spanId),
      severityText: orEmpty(log.severityText),
      severityNumber: log.severityNumber ?? 0,
      serviceName: orEmpty(resourceMap['service.name']),
      body: otlpString(log.body),
      eventName: orEmpty(log.eventName),
      attributes,
      resource: resourceMap,
    },
  }
}

/** The row of an OTLP span. */
function spanRow(span: OtlpSpan, resourceMap: Record<string, string>): Row<SpanRecord> {
  const start = BigInt(span.startTimeUnixNano)
  return {
    environment: orEmpty(resourceMap[ENVIRONMENT_ATTRIBUTE]),
    nanos: start,
    record: {
      timestamp: nanosToIso(start),
      traceId: span.traceId,
      spanId: span.spanId,
      parentSpanId: orEmpty(span.parentSpanId),
      name: span.name,
      kind: SPAN_KINDS[span.kind ?? 0] ?? 'Unspecified',
      serviceName: orEmpty(resourceMap['service.name']),
      durationNs: Number(BigInt(span.endTimeUnixNano) - start),
      statusCode: STATUS_CODES[span.status?.code ?? 0] ?? 'Unset',
      statusMessage: orEmpty(span.status?.message),
      attributes: otlpAttributes(span.attributes),
      resource: resourceMap,
    },
  }
}

const unitOf = (a: Record<string, string>) => a['user.id'] || a['benchdog.anonymous_id'] || ''

/** The unit of an exposure row to the flag of the query, before `to`, or `''` for another row. */
function exposureUnit({ nanos, record }: Row<LogRecord>, flag: string, to: bigint): string {
  const a = record.attributes
  const exposed =
    record.eventName === EXPOSURE_EVENT && nanos < to && a['feature_flag.key'] === flag
  return exposed ? unitOf(a) : ''
}

/** The first exposure of each unit to the flag of the query, before the end of its range. */
function firstExposures(rows: Row<LogRecord>[], query: ExperimentQuery) {
  const to = isoToNanos(query.to)
  const first = new Map<string, { variant: string; nanos: bigint }>()
  for (const row of rows) {
    const unit = exposureUnit(row, query.flag, to)
    const known = first.get(unit)
    if (unit && (!known || row.nanos < known.nanos)) {
      first.set(unit, {
        variant: row.record.attributes['feature_flag.result.variant'] ?? '',
        nanos: row.nanos,
      })
    }
  }
  return first
}

/** The amount of an event of a metric: a count, or the value of its property. */
const metricAmount = (metric: ExperimentQuery['metric'], a: Record<string, string>): number =>
  metric.aggregate === 'sum' ? Number(a[metric.property ?? '']) || 0 : 1

/** The window of an event around the first exposure `t`: after it (`value`), before it, or none. */
function windowOf(nanos: bigint, { t, size }: ExposureWindow): 'value' | 'pre' | null {
  if (nanos >= t && nanos < t + size) return 'value'
  return nanos >= t - size && nanos < t ? 'pre' : null
}

/** The first exposure of a unit, and the size of the window of the metric. */
interface ExposureWindow {
  t: bigint
  size: bigint
}

/** The value (after the exposure) and the value before it of a metric, for the events of a unit. */
function windowTotals(
  events: Row<LogRecord>[],
  metric: ExperimentQuery['metric'],
  around: ExposureWindow,
): { value: number; pre: number } {
  const totals = { value: 0, pre: 0 }
  for (const { nanos, record } of events) {
    const part = windowOf(nanos, around)
    if (part) totals[part] += metricAmount(metric, record.attributes)
  }
  return metric.aggregate === 'conversion'
    ? { value: totals.value > 0 ? 1 : 0, pre: totals.pre > 0 ? 1 : 0 }
    : totals
}

/** `true` for a span of an AI call: it has an operation or a request model. */
const isAiSpan = (record: SpanRecord): boolean =>
  Boolean(record.attributes['gen_ai.operation.name'] || record.attributes['gen_ai.request.model'])

const attributeNumber = (a: Record<string, string>, key: string): number => Number(a[key] ?? 0) || 0

/** The usage of the provider and the model of an AI span, in `models`. It starts empty. */
function modelUsage(models: Map<string, AiModelUsage & { totalNs: number }>, record: SpanRecord) {
  const a = record.attributes
  const provider = a['gen_ai.provider.name'] || a['gen_ai.system'] || ''
  const model = a['gen_ai.response.model'] || a['gen_ai.request.model'] || ''
  const key = `${provider}\n${model}`
  const usage = models.get(key) ?? {
    provider,
    model,
    calls: 0,
    errors: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    meanDurationNs: 0,
    totalNs: 0,
  }
  models.set(key, usage)
  return usage
}

/** Adds the call of an AI span to its usage. */
function addAiCall(usage: AiModelUsage & { totalNs: number }, record: SpanRecord): void {
  const a = record.attributes
  usage.calls += 1
  if (record.statusCode === 'Error') usage.errors += 1
  usage.inputTokens += attributeNumber(a, 'gen_ai.usage.input_tokens')
  usage.outputTokens += attributeNumber(a, 'gen_ai.usage.output_tokens')
  usage.costUsd += attributeNumber(a, 'benchdog.gen_ai.cost_usd')
  usage.totalNs += record.durationNs
}

const replayCount = (a: Record<string, string>, key: string): number =>
  Number(a[`benchdog.replay.${key}`] ?? 0) || 0

/** The summary of a replay, from its first chunk, with no chunk added. */
function newReplaySummary(id: string, { nanos, record }: Row<LogRecord>) {
  const a = record.attributes
  return {
    replayId: id,
    nanos,
    start: record.timestamp,
    end: record.timestamp,
    chunks: 0,
    sessionId: a['session.id'] ?? '',
    userId: a['user.id'] ?? '',
    anonymousId: a['benchdog.anonymous_id'] ?? '',
    pageLoad: 0,
    entryUrl: '',
    device: '',
    userAgent: '',
    release: record.resource['service.version'] ?? '',
    activeMs: 0,
    errors: 0,
    failedRequests: 0,
    rageClicks: 0,
    deadClicks: 0,
    consoleErrors: 0,
  }
}

/** Adds a chunk to the summary of its replay. */
function addReplayChunk(replay: ReplaySummary, record: LogRecord): void {
  const a = record.attributes
  replay.end = record.timestamp
  replay.chunks += 1
  replay.pageLoad = Math.max(replay.pageLoad, replayCount(a, 'page'))
  if (!replay.entryUrl) replay.entryUrl = a['benchdog.replay.url'] ?? ''
  if (!replay.userAgent && a['user_agent.original']) {
    replay.userAgent = a['user_agent.original']
    replay.device = deviceName(replay.userAgent)
  }
  replay.activeMs += replayCount(a, 'active_ms')
  replay.errors += replayCount(a, 'errors')
  replay.failedRequests += replayCount(a, 'failed_requests')
  replay.rageClicks += replayCount(a, 'rage_clicks')
  replay.deadClicks += replayCount(a, 'dead_clicks')
  replay.consoleErrors += replayCount(a, 'console_errors')
}

/** An issue group from its first error record, with no record counted. */
const newIssueGroup = (print: string, record: LogRecord): IssueGroup => ({
  fingerprint: print,
  type: '',
  message: '',
  count: 0,
  firstSeen: record.timestamp,
  lastSeen: record.timestamp,
  releases: [],
  users: null,
})

/** Adds the release of an error record to its group: a new release, or a newer last time. */
function addRelease(group: IssueGroup, record: LogRecord): void {
  const name = record.resource['service.version']
  const release = group.releases.find(r => r.release === name)
  if (release) release.lastSeen = record.timestamp
  else if (name) {
    group.releases.push({ release: name, firstSeen: record.timestamp, lastSeen: record.timestamp })
  }
}

const newLineTotals = (): LineTotals => ({
  durationsMs: [],
  errors: 0,
  issues: new Map<string, number>(),
  logs: {},
  newest: -1n,
  fn: '',
  service: '',
})

/** `true` when there is no known record, or when `nanos` is newer than it. */
const isNewer = (known: { nanos: bigint } | undefined, nanos: bigint): boolean =>
  !known || nanos > known.nanos

/** The totals of a line (they start empty), with the newest function, service, trace and replay. */
function lineTotals(
  lines: Map<number, LineTotals>,
  row: Row<SpanRecord | LogRecord>,
  code: CodeOrigin,
): LineTotals {
  const line = lines.get(code.line!) ?? newLineTotals()
  lines.set(code.line!, line)
  const { record, nanos } = row
  if (nanos > line.newest) {
    line.newest = nanos
    line.fn = code.function ?? ''
    line.service = record.serviceName
  }
  if (record.traceId && isNewer(line.trace, nanos)) line.trace = { nanos, id: record.traceId }
  const replay = record.attributes[REPLAY_ID_ATTRIBUTE]
  if (replay && isNewer(line.replay, nanos)) line.replay = { nanos, id: replay }
  return line
}

/** Adds a log record of a line: a log of its level, or an error of its issue. */
function addLogToLine(line: LineTotals, row: Row<LogRecord>, code: CodeOrigin): void {
  const { attributes, severityText } = row.record
  const print = attributes[FINGERPRINT_ATTRIBUTE]
  if (!print) {
    line.logs[severityText] = (line.logs[severityText] ?? 0) + 1
    return
  }
  line.errors += 1
  line.issues.set(print, (line.issues.get(print) ?? 0) + 1)
  if (isNewer(line.error, row.nanos)) {
    line.error = { nanos: row.nanos, frames: attributes[FRAMES_ATTRIBUTE], file: code.file }
  }
}

/** The line of the result: the totals of the line, with the context of its newest error. */
function codeLine(number: number, line: LineTotals): CodeLine {
  const context = line.error && lineContext(line.error.frames, line.error.file, number)
  return {
    line: number,
    function: line.fn,
    service: line.service,
    spans: line.durationsMs.length,
    p95Ms: nearestRank(line.durationsMs, 0.95) ?? 0,
    errors: line.errors,
    issues: [...line.issues.entries()]
      .sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1))
      .map(([print]) => print),
    logs: line.logs,
    ...(line.trace ? { newestTraceId: line.trace.id } : {}),
    ...(line.replay ? { newestReplayId: line.replay.id } : {}),
    ...(context ? { context } : {}),
  }
}

/**
 * An {@link ObserveStore} in memory, for tests, demos and the guide. It takes OTLP JSON, as the
 * Collector does. It does not redact or sample: the SDKs and the Collector do that.
 */
export class MemoryObserveStore implements ObserveStore, PrivacyStore, SourceMapStore {
  private readonly spans: Row<SpanRecord>[] = []
  private readonly logRecords: Row<LogRecord>[] = []
  private readonly rejects: Row<LogRecord>[] = []
  private readonly replayRecords: Row<LogRecord>[] = []
  private consentLog: ConsentEntry[] = []
  private aliases: AliasEntry[] = []
  private readonly maps: (SourceMap & { environment: string })[] = []

  /** Adds the log records of an OTLP logs request. */
  ingestLogs(request: OtlpLogsRequest): void {
    for (const { resource, scopeLogs } of request.resourceLogs) {
      const resourceMap = otlpAttributes(resource?.attributes)
      for (const { logRecords } of scopeLogs ?? []) {
        for (const log of logRecords ?? []) {
          const row = logRow(log, resourceMap)
          this.logTable(log.eventName, row.record.attributes).push(row)
        }
      }
    }
  }

  /** The Collector sends a replay chunk and a rejected event to their own tables. */
  private logTable(eventName: string | undefined, attributes: Record<string, string>) {
    if (eventName === REPLAY_EVENT) return this.replayRecords
    return eventName && attributes[REJECT_ATTRIBUTE] ? this.rejects : this.logRecords
  }

  /** Adds the spans of an OTLP traces request. */
  ingestTraces(request: OtlpTracesRequest): void {
    for (const { resource, scopeSpans } of request.resourceSpans) {
      const resourceMap = otlpAttributes(resource?.attributes)
      for (const { spans } of scopeSpans ?? []) {
        for (const span of spans ?? []) this.spans.push(spanRow(span, resourceMap))
      }
    }
  }

  async eventCounts(environment: string, query: EventCountQuery): Promise<EventCount[]> {
    const size = query.interval === 'hour' ? HOUR : DAY
    const counts = new Map<string, EventCount>()
    for (const { environment: env, nanos, record } of this.logRecords) {
      if (env !== environment || !record.eventName || !inRange(nanos, query)) continue
      if (query.name !== undefined && record.eventName !== query.name) continue
      const ms = Number(nanos / 1_000_000n)
      const bucket = new Date(ms - (ms % size)).toISOString()
      const key = `${bucket} ${record.eventName}`
      const count = counts.get(key) ?? { name: record.eventName, bucket, count: 0 }
      count.count += 1
      counts.set(key, count)
    }
    return [...counts.values()].sort((a, b) =>
      a.bucket === b.bucket ? (a.name < b.name ? -1 : 1) : a.bucket < b.bucket ? -1 : 1,
    )
  }

  async eventUsers(environment: string, range: TimeRange): Promise<EventUsers[]> {
    const names = new Map<string, { events: number; ids: Set<string> }>()
    for (const { environment: env, nanos, record } of this.logRecords) {
      if (env !== environment || !record.eventName || !inRange(nanos, range)) continue
      const name = names.get(record.eventName) ?? { events: 0, ids: new Set<string>() }
      names.set(record.eventName, name)
      name.events += 1
      const id = record.attributes['user.id'] || record.attributes['benchdog.anonymous_id']
      if (id) name.ids.add(id)
    }
    // The names with the most events, then by name (as the ClickHouse store).
    return [...names]
      .sort(([a, x], [b, y]) => y.events - x.events || (a < b ? -1 : 1))
      .slice(0, MAX_EVENT_USER_NAMES)
      .map(([name, { ids }]) => ({ name, users: ids.size || null }))
      .sort((a, b) => (a.name < b.name ? -1 : 1))
  }

  async exposureCounts(environment: string, range: TimeRange): Promise<ExposureCount[]> {
    const counts = new Map<string, ExposureCount>()
    const totals = new Map<string, number>()
    for (const { environment: env, nanos, record } of this.logRecords) {
      const flag = record.attributes['feature_flag.key']
      if (env !== environment || record.eventName !== EXPOSURE_EVENT || !flag) continue
      if (!inRange(nanos, range)) continue
      const ms = Number(nanos / 1_000_000n)
      const bucket = (ms - (ms % HOUR)) / 1000
      const key = `${flag}\n${bucket}`
      const count = counts.get(key) ?? { flag, bucket, count: 0 }
      count.count += 1
      counts.set(key, count)
      totals.set(flag, (totals.get(flag) ?? 0) + 1)
    }
    // The flags with the most exposures, then by key (as the ClickHouse store).
    const kept = new Set(
      [...totals]
        .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
        .slice(0, MAX_EXPOSURE_FLAGS)
        .map(([flag]) => flag),
    )
    return [...counts.values()]
      .filter(c => kept.has(c.flag))
      .sort((a, b) => (a.flag === b.flag ? a.bucket - b.bucket : a.flag < b.flag ? -1 : 1))
  }

  async rejectCounts(environment: string, range: TimeRange): Promise<RejectCount[]> {
    const counts = new Map<string, RejectCount>()
    for (const { environment: env, nanos, record } of this.rejects) {
      if (env !== environment || !inRange(nanos, range)) continue
      const reason = record.attributes[REJECT_ATTRIBUTE]!
      const key = `${record.eventName}\n${reason}`
      const count = counts.get(key) ?? { name: record.eventName, reason, count: 0 }
      count.count += 1
      counts.set(key, count)
    }
    return [...counts.values()].sort((a, b) =>
      a.name === b.name ? (a.reason < b.reason ? -1 : 1) : a.name < b.name ? -1 : 1,
    )
  }

  async trace(environment: string, traceId: string): Promise<SpanRecord[]> {
    return this.spans
      .filter(row => row.environment === environment && row.record.traceId === traceId)
      .sort((a, b) => (a.nanos < b.nanos ? -1 : a.nanos > b.nanos ? 1 : 0))
      .map(row => row.record)
  }

  async logs(environment: string, query: LogQuery): Promise<LogRecord[]> {
    const text = query.q?.toLowerCase()
    return this.logRecords
      .filter(
        ({ environment: env, nanos, record }) =>
          env === environment &&
          !record.eventName &&
          inRange(nanos, query) &&
          logMatches(record, query, text),
      )
      .sort((a, b) => (a.nanos > b.nanos ? -1 : a.nanos < b.nanos ? 1 : 0))
      .slice(0, query.limit)
      .map(row => row.record)
  }

  async recordConsent(entry: ConsentEntry): Promise<void> {
    this.consentLog.push(structuredClone(entry))
  }

  async alias(entry: AliasEntry): Promise<void> {
    this.aliases.push({ ...entry })
  }

  /** The subject, and the ids that an alias links to it (one step each way). */
  private ids(environment: string, subject: string): string[] {
    const ids = new Set([subject])
    for (const a of this.aliases) {
      if (a.environment !== environment) continue
      if (a.actor === subject) ids.add(a.anonymousId)
      if (a.anonymousId === subject) ids.add(a.actor)
    }
    return [...ids].sort()
  }

  async exportSubject(environment: string, subject: string): Promise<SubjectExport> {
    const ids = this.ids(environment, subject)
    const has = (id: string | null | undefined) =>
      id !== null && id !== undefined && ids.includes(id)
    return {
      subject,
      ids,
      consent: this.consentLog.filter(c => c.environment === environment && has(c.subject)),
      aliases: this.aliases.filter(
        a => a.environment === environment && (has(a.actor) || has(a.anonymousId)),
      ),
      events: this.logRecords
        .filter(
          ({ environment: env, record }) =>
            env === environment &&
            record.eventName !== '' &&
            (has(record.attributes['user.id']) || has(record.attributes['benchdog.anonymous_id'])),
        )
        .sort((a, b) => (a.nanos < b.nanos ? -1 : a.nanos > b.nanos ? 1 : 0))
        .map(row => row.record),
    }
  }

  async deleteSubject(environment: string, subject: string): Promise<void> {
    const ids = this.ids(environment, subject)
    const mine = (attributes: Record<string, string>) =>
      ids.includes(attributes['user.id'] ?? '') ||
      ids.includes(attributes['benchdog.anonymous_id'] ?? '')
    const keep = <T>(rows: Row<T & { attributes: Record<string, string> }>[]) =>
      rows.filter(row => row.environment !== environment || !mine(row.record.attributes))
    this.logRecords.splice(0, this.logRecords.length, ...keep(this.logRecords))
    this.rejects.splice(0, this.rejects.length, ...keep(this.rejects))
    this.spans.splice(0, this.spans.length, ...keep(this.spans))
    this.replayRecords.splice(0, this.replayRecords.length, ...keep(this.replayRecords))
    this.consentLog = this.consentLog.filter(
      c => c.environment !== environment || !ids.includes(c.subject),
    )
    this.aliases = this.aliases.filter(
      a => a.environment !== environment || !(ids.includes(a.actor) || ids.includes(a.anonymousId)),
    )
  }

  async experimentUnits(environment: string, query: ExperimentQuery): Promise<ExperimentUnit[]> {
    const { metric } = query
    const window = BigInt(metric.windowDays) * 86_400_000_000_000n
    const from = isoToNanos(query.from)
    const rows = this.logRecords.filter(row => row.environment === environment)
    const units: ExperimentUnit[] = []
    for (const [unit, { variant, nanos }] of firstExposures(rows, query)) {
      if (nanos < from) continue
      const events = rows.filter(
        ({ record }) => record.eventName === metric.event && unitOf(record.attributes) === unit,
      )
      units.push({ unit, variant, ...windowTotals(events, metric, { t: nanos, size: window }) })
    }
    return units.sort((a, b) => (a.unit < b.unit ? -1 : 1))
  }

  /** The error records of an environment in a range, oldest first. */
  private errors(environment: string, range: TimeRange): Row<LogRecord>[] {
    return this.logRecords
      .filter(
        ({ environment: env, nanos, record }) =>
          env === environment &&
          !record.eventName &&
          Boolean(record.attributes[FINGERPRINT_ATTRIBUTE]) &&
          inRange(nanos, range),
      )
      .sort((a, b) => (a.nanos < b.nanos ? -1 : a.nanos > b.nanos ? 1 : 0))
  }

  async issues(environment: string, range: TimeRange): Promise<IssueGroup[]> {
    const groups = new Map<string, IssueGroup>()
    const ids = new Map<string, Set<string>>()
    for (const { record } of this.errors(environment, range)) {
      const print = record.attributes[FINGERPRINT_ATTRIBUTE]!
      const group = groups.get(print) ?? newIssueGroup(print, record)
      const users = ids.get(print) ?? new Set<string>()
      ids.set(print, users)
      const id = record.attributes['user.id'] || record.attributes['benchdog.anonymous_id']
      if (id) users.add(id)
      group.users = users.size || null
      group.type = record.attributes['exception.type'] ?? ''
      group.message = record.attributes['exception.message'] ?? ''
      group.count += 1
      group.lastSeen = record.timestamp
      addRelease(group, record)
      groups.set(print, group)
    }
    return [...groups.values()].sort((a, b) => (a.lastSeen > b.lastSeen ? -1 : 1))
  }

  async issueHours(environment: string, range: TimeRange): Promise<IssueHour[]> {
    const hours = new Map<string, IssueHour>()
    const newest = new Map<string, bigint>()
    for (const { nanos, record } of this.errors(environment, range)) {
      const fingerprint = record.attributes[FINGERPRINT_ATTRIBUTE]!
      const ms = Number(nanos / 1_000_000n)
      const bucket = (ms - (ms % HOUR)) / 1000
      const hour = hours.get(`${fingerprint}\n${bucket}`) ?? { fingerprint, bucket, count: 0 }
      hour.count += 1
      hours.set(`${fingerprint}\n${bucket}`, hour)
      if (nanos > (newest.get(fingerprint) ?? -1n)) newest.set(fingerprint, nanos)
    }
    // The issues with the newest record, as the ClickHouse store.
    const kept = new Set(
      [...newest]
        .sort(([a, x], [b, y]) => (x === y ? (a < b ? -1 : 1) : x > y ? -1 : 1))
        .slice(0, MAX_ISSUE_HOUR_ISSUES)
        .map(([fingerprint]) => fingerprint),
    )
    return [...hours.values()]
      .filter(h => kept.has(h.fingerprint))
      .sort((a, b) =>
        a.fingerprint === b.fingerprint
          ? a.bucket - b.bucket
          : a.fingerprint < b.fingerprint
            ? -1
            : 1,
      )
  }

  async issueBrowsers(environment: string, query: IssueBrowserQuery): Promise<BrowserCount[]> {
    const counts = new Map<string, number>()
    for (const { record } of this.errors(environment, query)) {
      const a = record.attributes
      if (a[FINGERPRINT_ATTRIBUTE] !== query.fingerprint || !a['user_agent.name']) continue
      const browser = `${a['user_agent.name']} ${a['user_agent.version'] ?? ''}`.trim()
      counts.set(browser, (counts.get(browser) ?? 0) + 1)
    }
    return [...counts]
      .map(([browser, count]) => ({ browser, count }))
      .sort((a, b) => b.count - a.count || (a.browser < b.browser ? -1 : 1))
      .slice(0, MAX_ISSUE_BROWSERS)
  }

  async issueEvents(environment: string, query: IssueEventQuery): Promise<LogRecord[]> {
    return this.errors(environment, query)
      .filter(row => row.record.attributes[FINGERPRINT_ATTRIBUTE] === query.fingerprint)
      .reverse()
      .slice(0, query.limit)
      .map(row => row.record)
  }

  async putSourceMap(environment: string, map: SourceMap): Promise<void> {
    const same = this.maps.findIndex(
      m => m.environment === environment && m.release === map.release && m.file === map.file,
    )
    if (same >= 0) this.maps.splice(same, 1)
    this.maps.push({ ...map, environment })
  }

  async sourceMaps(environment: string, release: string): Promise<SourceMap[]> {
    return this.maps
      .filter(m => m.environment === environment && m.release === release)
      .map(({ environment: _, ...map }) => map)
  }

  async sourceMapReleases(environment: string): Promise<SourceMapRelease[]> {
    const releases = new Map<string, SourceMapRelease>()
    for (const m of this.maps) {
      if (m.environment !== environment) continue
      const release = releases.get(m.release) ?? {
        release: m.release,
        files: [],
        uploadedAt: m.uploadedAt,
      }
      release.files.push(m.file)
      if (m.uploadedAt > release.uploadedAt) release.uploadedAt = m.uploadedAt
      releases.set(m.release, release)
    }
    return [...releases.values()].sort((a, b) => (a.uploadedAt > b.uploadedAt ? -1 : 1))
  }

  /** The spans in the range of each trace with a span that matches the search, sorted. */
  private matchedTraces(environment: string, query: TraceQuery): Map<string, Row<SpanRecord>[]> {
    const name = query.name?.toLowerCase()
    const matches = (span: SpanRecord) =>
      (query.service === undefined || span.serviceName === query.service) &&
      (name === undefined || span.name.toLowerCase().includes(name)) &&
      (!query.errors || span.statusCode === 'Error') &&
      (query.minDurationNs === undefined || span.durationNs >= query.minDurationNs)
    const traces = new Map<string, Row<SpanRecord>[]>()
    for (const row of this.spans) {
      if (row.environment !== environment || !inRange(row.nanos, query)) continue
      const rows = traces.get(row.record.traceId)
      if (rows) rows.push(row)
      else traces.set(row.record.traceId, [row])
    }
    const keep = (rows: Row<SpanRecord>[]) =>
      rows.some(row => matches(row.record)) &&
      (query.release === undefined ||
        rows.some(row => row.record.resource['service.version'] === query.release))
    for (const [traceId, rows] of traces) {
      rows.sort(byNanos)
      const long =
        query.maxDurationNs !== undefined &&
        MemoryObserveStore.traceDuration(rows) > BigInt(Math.floor(query.maxDurationNs))
      if (!keep(rows) || long) traces.delete(traceId)
    }
    return traces
  }

  /** From the start of the first span to the end of the last span, in nanoseconds. */
  private static traceDuration(sorted: Row<SpanRecord>[]): bigint {
    const end = sorted.reduce(
      (max, row) =>
        row.nanos + BigInt(row.record.durationNs) > max
          ? row.nanos + BigInt(row.record.durationNs)
          : max,
      0n,
    )
    return end - sorted[0]!.nanos
  }

  /** For each service, the sum of the durations of its spans in ms. */
  private static serviceTimes(rows: Row<SpanRecord>[]) {
    const ns = new Map<string, number>()
    for (const { record } of rows) {
      ns.set(record.serviceName, (ns.get(record.serviceName) ?? 0) + record.durationNs)
    }
    return {
      serviceCount: ns.size,
      services: Object.fromEntries([...ns].map(([service, n]) => [service, n / 1e6])),
    }
  }

  async traceFacets(environment: string, query: TraceQuery): Promise<TraceFacets> {
    const facets: TraceFacets = {
      services: {},
      status: { ok: 0, error: 0 },
      releases: {},
      durationsMs: [],
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      hours: [],
    }
    const durations: number[] = []
    const hours = new Map<number, TraceHour>()
    for (const rows of this.matchedTraces(environment, query).values()) {
      // The hour of the first span of the trace (DEC-4 of the console API data PRD).
      const ms = Number(
        rows.reduce((min, row) => (row.nanos < min ? row.nanos : min), rows[0]!.nanos) / 1_000_000n,
      )
      const bucket = (ms - (ms % HOUR)) / 1000
      const hour = hours.get(bucket) ?? { bucket, traces: 0, errors: 0 }
      hours.set(bucket, hour)
      hour.traces += 1
      if (rows.some(row => row.record.statusCode === 'Error')) hour.errors += 1
      const add = (map: Record<string, number>, keys: string[]) => {
        for (const key of new Set(keys)) map[key] = (map[key] ?? 0) + 1
      }
      add(
        facets.services,
        rows.map(row => row.record.serviceName),
      )
      add(
        facets.releases,
        rows.map(row => row.record.resource['service.version'] ?? '').filter(Boolean),
      )
      if (rows.some(row => row.record.statusCode === 'Error')) facets.status.error += 1
      else facets.status.ok += 1
      durations.push(Number(MemoryObserveStore.traceDuration(rows)) / 1e6)
    }
    durations.sort((a, b) => a - b)
    facets.durationsMs = durationSample(durations)
    facets.p50Ms = nearestRank(durations, 0.5) ?? 0
    facets.p95Ms = nearestRank(durations, 0.95) ?? 0
    facets.p99Ms = nearestRank(durations, 0.99) ?? 0
    if (hasTraceHours(query)) facets.hours = [...hours.values()].sort((a, b) => a.bucket - b.bucket)
    return facets
  }

  /** The spans and the log records (not events) of the code query, each with its code. */
  private coded(environment: string, query: CodeQuery) {
    const keep = (row: Row<SpanRecord | LogRecord>, code: CodeOrigin | null): code is CodeOrigin =>
      code !== null &&
      row.environment === environment &&
      inRange(row.nanos, query) &&
      (query.release === undefined || row.record.resource['service.version'] === query.release) &&
      (query.service === undefined || row.record.serviceName === query.service) &&
      (query.file === undefined || fileMatches(code.file, query.file))
    const spans = this.spans.flatMap(row => {
      const code = codeOrigin(row.record.attributes)
      return keep(row, code) ? [{ row, code }] : []
    })
    const logs = this.logRecords.flatMap(row => {
      const code = row.record.eventName ? null : recordCode(row.record.attributes)
      return keep(row, code) ? [{ row, code }] : []
    })
    return { spans, logs }
  }

  async codeFiles(environment: string, query: CodeQuery): Promise<CodeFile[]> {
    const files = new Map<string, CodeFile>()
    const fileOf = (code: CodeOrigin, service: string) => {
      const key = `${code.file}\n${service}`
      const file = files.get(key) ?? { file: code.file, service, spans: 0, errors: 0, logs: 0 }
      files.set(key, file)
      return file
    }
    const { spans, logs } = this.coded(environment, query)
    for (const { row, code } of spans) fileOf(code, row.record.serviceName).spans += 1
    for (const { row, code } of logs) {
      const file = fileOf(code, row.record.serviceName)
      if (row.record.attributes[FINGERPRINT_ATTRIBUTE]) file.errors += 1
      else file.logs += 1
    }
    return [...files.values()].sort(byErrorsAndSpans).slice(0, MAX_CODE_FILES)
  }

  async codeLines(environment: string, query: CodeQuery & { file: string }): Promise<CodeLine[]> {
    const lines = new Map<number, LineTotals>()
    const { spans, logs } = this.coded(environment, query)
    for (const { row, code } of spans) {
      if (code.line) lineTotals(lines, row, code).durationsMs.push(row.record.durationNs / 1e6)
    }
    for (const { row, code } of logs) {
      if (code.line) addLogToLine(lineTotals(lines, row, code), row, code)
    }
    return [...lines.entries()]
      .sort(([a], [b]) => a - b)
      .slice(0, MAX_CODE_LINES)
      .map(([number, line]) => codeLine(number, line))
  }

  async searchTraces(environment: string, query: TraceQuery): Promise<TraceSummary[]> {
    const found: (TraceSummary & { nanos: bigint })[] = []
    for (const [traceId, sorted] of this.matchedTraces(environment, query)) {
      const first = sorted[0]!
      const root = sorted.find(row => !row.record.parentSpanId) ?? first
      found.push({
        traceId,
        nanos: first.nanos,
        start: first.record.timestamp,
        durationNs: Number(MemoryObserveStore.traceDuration(sorted)),
        rootName: root.record.name,
        rootService: root.record.serviceName,
        spanCount: sorted.length,
        errorCount: sorted.filter(row => row.record.statusCode === 'Error').length,
        ...MemoryObserveStore.serviceTimes(sorted),
      })
    }
    return found
      .sort((a, b) => (a.nanos > b.nanos ? -1 : a.nanos < b.nanos ? 1 : 0))
      .slice(0, query.limit)
      .map(({ nanos: _, ...summary }) => summary)
  }

  async aiUsage(environment: string, range: TimeRange): Promise<AiModelUsage[]> {
    const models = new Map<string, AiModelUsage & { totalNs: number }>()
    for (const { environment: env, nanos, record } of this.spans) {
      if (env !== environment || !inRange(nanos, range) || !isAiSpan(record)) continue
      const usage = modelUsage(models, record)
      addAiCall(usage, record)
      usage.meanDurationNs = usage.totalNs / usage.calls
    }
    return [...models.values()]
      .sort((a, b) => b.calls - a.calls || (a.model < b.model ? -1 : 1))
      .map(({ totalNs: _, ...usage }) => usage)
  }

  async replays(environment: string, query: ReplayQuery): Promise<ReplayList> {
    const all = this.replaySummaries(environment, row => inRange(row.nanos, query))
    const sessions = new Set(all.map(r => r.sessionId || `replay:${r.replayId}`)).size
    return { replays: all.filter(r => replayMatches(r, query)), total: all.length, sessions }
  }

  async replayMeta(environment: string, replayId: string): Promise<ReplayMeta | null> {
    const [replay] = this.replaySummaries(
      environment,
      row => row.record.attributes[REPLAY_ID_ATTRIBUTE] === replayId,
    )
    if (!replay) return null
    const pageLoads = replay.sessionId
      ? this.replaySummaries(
          environment,
          row => row.record.attributes['session.id'] === replay.sessionId,
        )
          .map(r => ({ replayId: r.replayId, pageLoad: r.pageLoad, entryUrl: r.entryUrl }))
          .sort((a, b) => a.pageLoad - b.pageLoad || (a.replayId < b.replayId ? -1 : 1))
      : []
    return {
      sessionId: replay.sessionId,
      pageLoad: replay.pageLoad,
      pageLoads,
      userId: replay.userId,
      anonymousId: replay.anonymousId,
      device: replay.device,
      userAgent: replay.userAgent,
      release: replay.release,
    }
  }

  async replayErrors(environment: string, query: ReplayErrorQuery): Promise<LogRecord[]> {
    return this.logRecords
      .filter(
        ({ environment: env, nanos, record }) =>
          env === environment &&
          inRange(nanos, query) &&
          record.attributes[REPLAY_ID_ATTRIBUTE] === query.replayId &&
          Boolean(record.attributes[FINGERPRINT_ATTRIBUTE]),
      )
      .sort((a, b) => (a.nanos < b.nanos ? -1 : a.nanos > b.nanos ? 1 : 0))
      .map(row => row.record)
  }

  async replayTraces(environment: string, query: ReplayErrorQuery): Promise<string[]> {
    const ids = this.spans
      .filter(
        ({ environment: env, nanos, record }) =>
          env === environment &&
          inRange(nanos, query) &&
          record.attributes[REPLAY_ID_ATTRIBUTE] === query.replayId,
      )
      .map(row => row.record.traceId)
    return [...new Set(ids)].sort()
  }

  /** The summary of each replay with a chunk that `keep` keeps, the newest start first. */
  private replaySummaries(
    environment: string,
    keep: (row: Row<LogRecord>) => boolean,
  ): ReplaySummary[] {
    const found = new Map<string, ReplaySummary & { nanos: bigint }>()
    const rows = this.replayRecords
      .filter(row => row.environment === environment && keep(row))
      .sort(byNanos)
    for (const row of rows) {
      const id = row.record.attributes[REPLAY_ID_ATTRIBUTE] ?? ''
      const replay = found.get(id) ?? newReplaySummary(id, row)
      addReplayChunk(replay, row.record)
      found.set(id, replay)
    }
    return [...found.values()]
      .sort((a, b) => (a.nanos > b.nanos ? -1 : a.nanos < b.nanos ? 1 : 0))
      .map(({ nanos: _, ...replay }) => replay)
  }

  async replayChunks(environment: string, replayId: string): Promise<ReplayChunk[]> {
    return this.replayRecords
      .filter(
        row =>
          row.environment === environment &&
          row.record.attributes[REPLAY_ID_ATTRIBUTE] === replayId,
      )
      .map(row => ({
        seq: Number(row.record.attributes['benchdog.replay.seq'] ?? 0),
        timestamp: row.record.timestamp,
        events: row.record.body,
      }))
      .sort((a, b) => a.seq - b.seq)
  }

  async alertMetric(
    environment: string,
    range: TimeRange,
    metric: AlertMetric,
  ): Promise<number | null> {
    const logs = this.logRecords.filter(
      row => row.environment === environment && !row.record.eventName && inRange(row.nanos, range),
    )
    if (metric.kind === 'errors') {
      return logs.filter(row => row.record.attributes[FINGERPRINT_ATTRIBUTE]).length
    }
    if (metric.kind === 'vital') {
      const values = logs
        .filter(
          ({ record: { attributes: a } }) =>
            a['benchdog.kind'] === 'web_vital' && a['web_vital.name'] === metric.name,
        )
        .map(row => Number(row.record.attributes['web_vital.value']))
      return nearestRank(values, 0.75)
    }
    const durations = this.spans
      .filter(
        row =>
          row.environment === environment &&
          inRange(row.nanos, range) &&
          (metric.span === undefined || row.record.name === metric.span),
      )
      .map(row => row.record.durationNs / 1e6)
    return nearestRank(durations, 0.95)
  }
}
