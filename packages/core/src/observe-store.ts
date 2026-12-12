/**
 * The read side of Benchdog Observe. `@benchdog-ts/observe` has a ClickHouse store and a memory
 * store. The admin API serves the query routes from a store of this type.
 *
 * The environment is the resource attribute `deployment.environment.name` of each record. Thus
 * one Collector and one database hold the data of all environments, and the roles of the flag
 * routes apply to the query routes.
 */

import type { FrameContext } from './code-links.js'

/** A time range. Each time is an ISO 8601 string. `from` is in the range, `to` is not. */
export interface TimeRange {
  from: string
  to: string
}

/** One span, as the query routes give it. */
export interface SpanRecord {
  /** The start time, ISO 8601 with nanoseconds. */
  timestamp: string
  traceId: string
  spanId: string
  parentSpanId: string
  name: string
  kind: string
  serviceName: string
  /** The duration in nanoseconds. */
  durationNs: number
  /** `Unset`, `Ok` or `Error`. */
  statusCode: string
  statusMessage: string
  attributes: Record<string, string>
  resource: Record<string, string>
}

/** One log record, as the query routes give it. An event is a log record with an event name. */
export interface LogRecord {
  timestamp: string
  traceId: string
  spanId: string
  severityText: string
  severityNumber: number
  serviceName: string
  body: string
  eventName: string
  attributes: Record<string, string>
  resource: Record<string, string>
}

/** The count of one event name in one time bucket. */
export interface EventCount {
  name: string
  /** The start of the bucket, ISO 8601. */
  bucket: string
  count: number
}

/**
 * The count of the records of one UTC hour (the console API data PRD). `bucket` is the start of
 * the hour in Unix seconds.
 */
export interface HourCount {
  bucket: number
  count: number
}

/** The exposures (`feature_flag.evaluation` events) of one flag in one hour (DEC-2). */
export interface ExposureCount extends HourCount {
  flag: string
}

/** The most flags that {@link ObserveStore.exposureCounts} gives: the flags with the most exposures. */
export const MAX_EXPOSURE_FLAGS = 500

/**
 * The distinct identities of the events of one name (DEC-3 of the console API data PRD). The
 * identity of a record is its `user.id`, else its `benchdog.anonymous_id`. `users` is `null` when
 * no event of the name has an identity.
 */
export interface EventUsers {
  name: string
  users: number | null
}

/** The most event names that {@link ObserveStore.eventUsers} gives: the names with the most events. */
export const MAX_EVENT_USER_NAMES = 500

/** The count of the rejected events of one name and reason (OBSERVE.md section 8.1). */
export interface RejectCount {
  name: string
  /** `<code> <path>`, for example `REQUIRED /total`. */
  reason: string
  count: number
}

/** The log attribute that the Collector sets on a rejected event. */
export const REJECT_ATTRIBUTE = 'benchdog.reject'

/**
 * The event name of a chunk of a session replay. Its body is a JSON array of rrweb events, and
 * its attributes have {@link REPLAY_ID_ATTRIBUTE} and `benchdog.replay.seq`. The Collector sends
 * the chunks to their own table (`bd_replays`), not to the events.
 */
export const REPLAY_EVENT = 'benchdog.replay'

/** The attribute with the id of the replay: on each chunk, and on the spans and errors of it. */
export const REPLAY_ID_ATTRIBUTE = 'benchdog.replay.id'

/** The query of {@link ObserveStore.eventCounts}. */
export interface EventCountQuery extends TimeRange {
  interval: 'hour' | 'day'
  /** Only this event name. */
  name?: string
}

/** The query of {@link ObserveStore.logs}. */
export interface LogQuery extends TimeRange {
  /** Text that the body must contain, in any letter case. */
  q?: string
  traceId?: string
  spanId?: string
  /** The code file of the record: the same file, or a path that ends with `/` and the file. */
  codeFile?: string
  /** The code line of the record. */
  codeLine?: number
  /** 1 through 500. */
  limit: number
}

/** The log attribute that puts an error record in an issue (OBSERVE.md section 6). */
export const FINGERPRINT_ATTRIBUTE = 'benchdog.fingerprint'

/** One release (`service.version`) of an issue: its first and its last error record. */
export interface IssueRelease {
  release: string
  firstSeen: string
  lastSeen: string
}

/**
 * One issue: the error records with the same fingerprint (OBSERVE.md section 6). An error record
 * is a log record with the attribute {@link FINGERPRINT_ATTRIBUTE}.
 */
export interface IssueGroup {
  fingerprint: string
  /** `exception.type` of the newest record. */
  type: string
  /** `exception.message` of the newest record. */
  message: string
  count: number
  firstSeen: string
  lastSeen: string
  /** The releases of the records, oldest first. A record with no release is in no release. */
  releases: IssueRelease[]
  /**
   * The distinct identities (`user.id`, else `benchdog.anonymous_id`) of the records in the
   * range, or `null` when no record has one: a backend error record has no identity (DEC-5 of
   * the console API data PRD).
   */
  users: number | null
}

/** The error records of one issue in one UTC hour (DEC-5 of the console API data PRD). */
export interface IssueHour extends HourCount {
  fingerprint: string
}

/**
 * The most issues that {@link ObserveStore.issueHours} gives: the issues with the newest record in
 * the range.
 */
export const MAX_ISSUE_HOUR_ISSUES = 500

/**
 * The error records of one issue in one browser (FR-6 of the console API data PRD). `browser` is
 * `user_agent.name` and `user_agent.version` of the record, for example `Safari 18`.
 */
export interface BrowserCount {
  browser: string
  count: number
}

/** The most browsers that {@link ObserveStore.issueBrowsers} gives (NFR-2). */
export const MAX_ISSUE_BROWSERS = 10

/** The query of {@link ObserveStore.issueBrowsers}. */
export interface IssueBrowserQuery extends TimeRange {
  fingerprint: string
}

/** The query of {@link ObserveStore.issueEvents}. */
export interface IssueEventQuery extends TimeRange {
  fingerprint: string
  /** 1 through 100. */
  limit: number
}

/**
 * The query of {@link ObserveStore.searchTraces}. A trace matches when one of its spans matches
 * `service`, `name`, `errors` and `minDurationNs`, and the trace matches `release` and
 * `maxDurationNs`.
 */
export interface TraceQuery extends TimeRange {
  /** `service.name` of the span. */
  service?: string
  /** Text that the span name must contain, in any letter case. */
  name?: string
  /** Only spans with the status `Error`. */
  errors?: boolean
  /** Only spans of this duration or longer, in nanoseconds. */
  minDurationNs?: number
  /**
   * Only traces with a span of this release (`service.version`). The span can be another span
   * than the span that matches the other filters.
   */
  release?: string
  /** Only traces of this duration or shorter ({@link TraceSummary.durationNs}), in nanoseconds. */
  maxDurationNs?: number
  /** 1 through 200. */
  limit: number
}

/** One trace that a search found. */
export interface TraceSummary {
  traceId: string
  /** The start of the first span in the range. */
  start: string
  /** From the start of the first span to the end of the last span, in nanoseconds. */
  durationNs: number
  /** The span with no parent, else the first span. */
  rootName: string
  rootService: string
  spanCount: number
  errorCount: number
  /** The number of services with a span in the trace. */
  serviceCount: number
  /**
   * For each service of the trace, the sum of the durations of its spans in ms. A child span
   * that overlaps its parent counts twice, so the sum is not the exec time of the service.
   */
  services: Record<string, number>
}

/**
 * The counts of the traces that a search finds (the filters of {@link TraceQuery}, with no
 * limit), for the facets of the trace list.
 */
export interface TraceFacets {
  /** For each service, the traces with a span of it. */
  services: Record<string, number>
  /** The traces with no error span, and with one or more. */
  status: { ok: number; error: number }
  /** For each release (`service.version`), the traces with a span of it. */
  releases: Record<string, number>
  /** The durations of the traces in ms, for the histogram, at most 1,000 (a sample). */
  durationsMs: number[]
  /** The nearest-rank quantiles of the durations in ms, or 0 with no trace. */
  p50Ms: number
  p95Ms: number
  p99Ms: number
  /**
   * The traces of the search by the hour of their first span, oldest first, with no entry for an
   * hour with no trace (DEC-4 of the console API data PRD). `[]` for a range of more than
   * {@link MAX_TRACE_HOURS} hours.
   */
  hours: TraceHour[]
}

/** The traces of one UTC hour, and the ones of them with an error span. */
export interface TraceHour {
  /** The start of the hour, in Unix seconds. */
  bucket: number
  traces: number
  errors: number
}

/** The longest range, in hours, of {@link TraceFacets.hours}: 7 days. */
export const MAX_TRACE_HOURS = 168

/** `true` when the range is {@link MAX_TRACE_HOURS} hours or less: the facets then have hours. */
export const hasTraceHours = (range: TimeRange) =>
  Date.parse(range.to) - Date.parse(range.from) <= MAX_TRACE_HOURS * 3_600_000

/**
 * The query of the Code page (FR-18 of the code links PRD). A file matches the code file of a
 * record when it is the same, or when the code file ends with `/` and the file. Thus a path in
 * the repository finds a path of a deploy (`app/x.rb` finds `/srv/app/x.rb`).
 */
export interface CodeQuery extends TimeRange {
  /** `service.version` of the record. */
  release?: string
  /** `service.name` of the record. */
  service?: string
  file?: string
}

/** One file of one service with telemetry: its spans, error records and other log records. */
export interface CodeFile {
  file: string
  service: string
  spans: number
  /** The error records (the records of the issues). */
  errors: number
  /** The log records that are not error records. */
  logs: number
}

/** One line of a file with telemetry. */
export interface CodeLine {
  line: number
  /** The code function of the newest record of the line. */
  function: string
  /** The service of the newest record of the line. */
  service: string
  spans: number
  /** The nearest-rank p95 of the span durations in ms, or 0 with no span. */
  p95Ms: number
  errors: number
  /** The fingerprints of the issues of the error records of the line. */
  issues: string[]
  /** The log records of the line by level (severityText), not the error records of issues. */
  logs: Record<string, number>
  newestTraceId?: string
  newestReplayId?: string
  /** The context lines of the newest error record of the line (from benchdog.frames). */
  context?: FrameContext
}

/** The most files that {@link ObserveStore.codeFiles} gives. */
export const MAX_CODE_FILES = 200
/** The most lines that {@link ObserveStore.codeLines} gives. */
export const MAX_CODE_LINES = 500
/** The most durations in {@link TraceFacets.durationsMs}. */
export const MAX_FACET_DURATIONS = 1000

/** The AI spans (OTel GenAI conventions) of one provider and model. */
export interface AiModelUsage {
  /** `gen_ai.provider.name`, else `gen_ai.system`. */
  provider: string
  /** `gen_ai.response.model`, else `gen_ai.request.model`. */
  model: string
  calls: number
  errors: number
  /** The sum of `gen_ai.usage.input_tokens`. */
  inputTokens: number
  /** The sum of `gen_ai.usage.output_tokens`. */
  outputTokens: number
  /** The sum of `benchdog.gen_ai.cost_usd`. */
  costUsd: number
  /** The mean duration, in nanoseconds. */
  meanDurationNs: number
}

/** One session replay: its chunks in the range. */
export interface ReplaySummary {
  replayId: string
  /** The time of the first and of the last chunk. */
  start: string
  end: string
  chunks: number
  /** `session.id`, `user.id` and `benchdog.anonymous_id` of the first chunk, or `''`. */
  sessionId: string
  userId: string
  anonymousId: string
  /** The page load number in the session (`benchdog.replay.page`), or 0 for an older SDK. */
  pageLoad: number
  /** The URL of the page when the replay started (`benchdog.replay.url`), or `''`. */
  entryUrl: string
  /** The browser and OS (`Chrome 131 · macOS`), from `user_agent.original`, or `''`. */
  device: string
  /** `user_agent.original` of the first chunk that has it, or `''`. */
  userAgent: string
  /** `service.version` of the first chunk, or `''`. */
  release: string
  /** The sums of the summary attributes of the chunks (OBSERVE.md section 8.2). */
  activeMs: number
  errors: number
  failedRequests: number
  rageClicks: number
  deadClicks: number
  consoleErrors: number
}

/** A signal that the replay list filters on: an error, a failed request, a rage or dead click. */
export type ReplaySignal = 'error' | 'failed' | 'rage' | 'dead'

/** The query of the replay list. Each filter that is given must hold (AND). */
export interface ReplayQuery extends TimeRange {
  /** Text in the replay id, the user id, the anonymous id or the entry URL, in any case. */
  q?: string
  /** Only the replays with each of these signals. */
  signals?: ReplaySignal[]
  /** Only the replays with a duration (first to last chunk) of this many ms or more. */
  minDurationMs?: number
}

/** The replays that match a query, and the number of replays and sessions in the range. */
export interface ReplayList {
  replays: ReplaySummary[]
  total: number
  /** The sessions in the range, before the filters. A replay with no session id is one. */
  sessions: number
}

/** One page load of a session, for the previous and next buttons of the replay page. */
export interface ReplayPageLoad {
  replayId: string
  pageLoad: number
  entryUrl: string
}

/** The metadata of one replay, from the summary columns of its chunks. */
export interface ReplayMeta {
  sessionId: string
  pageLoad: number
  /** The replays of the same session, by page load. `[]` with no session id. */
  pageLoads: ReplayPageLoad[]
  userId: string
  anonymousId: string
  device: string
  userAgent: string
  release: string
}

/** The error records of one replay in a time range. */
export interface ReplayErrorQuery extends TimeRange {
  replayId: string
}

/** One chunk of a replay. */
export interface ReplayChunk {
  seq: number
  timestamp: string
  /** The JSON array of rrweb events. */
  events: string
}

/** A metric of an alert condition, over a time range. */
export type AlertMetric =
  /** The number of error records (the records of the issues). */
  | { kind: 'errors' }
  /** The p95 duration of the spans, in milliseconds. With `span`, only the spans of that name. */
  | { kind: 'latency'; span?: string }
  /** The p75 of a web vital of the RUM (`web_vital.value`). */
  | { kind: 'vital'; name: 'LCP' | 'CLS' | 'INP' }

/** The data that the query routes read. */
export interface ObserveStore {
  /** Event counts for each name and bucket, sorted by bucket and then by name. */
  eventCounts(environment: string, query: EventCountQuery): Promise<EventCount[]>
  /**
   * The exposures of each flag in each hour of the range, sorted by flag and then by hour. At most
   * {@link MAX_EXPOSURE_FLAGS} flags.
   */
  exposureCounts(environment: string, range: TimeRange): Promise<ExposureCount[]>
  /**
   * The distinct identities of the events of each name in the range, sorted by name. At most
   * {@link MAX_EVENT_USER_NAMES} names.
   */
  eventUsers(environment: string, range: TimeRange): Promise<EventUsers[]>
  /** The rejected events, counted by name and reason, sorted by name and then by reason. */
  rejectCounts(environment: string, range: TimeRange): Promise<RejectCount[]>
  /** The spans of one trace, sorted by start time. An unknown trace gives `[]`. */
  trace(environment: string, traceId: string): Promise<SpanRecord[]>
  /** Log records (not events), newest first. */
  logs(environment: string, query: LogQuery): Promise<LogRecord[]>
  /** The units of an experiment: each one exposed to the flag in the range, sorted by unit. */
  experimentUnits(environment: string, query: ExperimentQuery): Promise<ExperimentUnit[]>
  /** The issues with an error record in the range, the newest `lastSeen` first. */
  issues(environment: string, range: TimeRange): Promise<IssueGroup[]>
  /**
   * The error records of each issue in each hour of the range, sorted by fingerprint and then by
   * hour, with no entry for an hour with no record. At most {@link MAX_ISSUE_HOUR_ISSUES} issues.
   */
  issueHours(environment: string, range: TimeRange): Promise<IssueHour[]>
  /**
   * The error records of one issue for each browser, the most records first, then by browser
   * name. A record with no `user_agent.name` is in no browser. At most {@link MAX_ISSUE_BROWSERS}.
   */
  issueBrowsers(environment: string, query: IssueBrowserQuery): Promise<BrowserCount[]>
  /** The error records of one issue, newest first. */
  issueEvents(environment: string, query: IssueEventQuery): Promise<LogRecord[]>
  /** The traces with a span that matches, the newest start first. */
  searchTraces(environment: string, query: TraceQuery): Promise<TraceSummary[]>
  /** The facets of the traces that the search finds, with no limit. */
  traceFacets(environment: string, query: TraceQuery): Promise<TraceFacets>
  /**
   * The files with a span or a log record in the range, for each service: the most errors first,
   * then the most spans, then by file and service. At most {@link MAX_CODE_FILES}.
   */
  codeFiles(environment: string, query: CodeQuery): Promise<CodeFile[]>
  /**
   * Each line of the file with a span or a log record in the range, in line order. At most
   * {@link MAX_CODE_LINES}. The issues are the most error records first.
   */
  codeLines(environment: string, query: CodeQuery & { file: string }): Promise<CodeLine[]>
  /**
   * The AI spans in the range, for each provider and model, the most calls first. An AI span has
   * `gen_ai.operation.name` or `gen_ai.request.model`.
   */
  aiUsage(environment: string, range: TimeRange): Promise<AiModelUsage[]>
  /**
   * The replays with a chunk in the range that match the query, the newest start first, and the
   * number of replays in the range. It reads only the summary columns, not the chunk bodies.
   */
  replays(environment: string, query: ReplayQuery): Promise<ReplayList>
  /** The metadata of one replay, or `null` for an unknown replay. */
  replayMeta(environment: string, replayId: string): Promise<ReplayMeta | null>
  /**
   * The error records (with a fingerprint) that have the replay id, in the range, oldest first.
   */
  replayErrors(environment: string, query: ReplayErrorQuery): Promise<LogRecord[]>
  /**
   * The ids of the traces with a span that has the replay id, in the range, sorted. A trace that
   * the sampler or the retention did not keep is not there.
   */
  replayTraces(environment: string, query: ReplayErrorQuery): Promise<string[]>
  /** The chunks of one replay, in `seq` order. An unknown replay gives `[]`. */
  replayChunks(environment: string, replayId: string): Promise<ReplayChunk[]>
  /**
   * The value of an alert metric in the range, or `null` when there is no data (a quantile of
   * no values). A quantile is the nearest rank: the value at place `ceil(q * n)` (from 1) of the
   * sorted values.
   */
  alertMetric(environment: string, range: TimeRange, metric: AlertMetric): Promise<number | null>
}

/** A source map of one file of a release. */
export interface SourceMap {
  release: string
  /**
   * The path of the minified file, with no scheme and host (`assets/app-3f9a2c1d.js`). A stack
   * frame uses the map when its file path ends with this path.
   */
  file: string
  /** The source map JSON. */
  map: string
  uploadedAt: string
}

/** A release that has source maps. */
export interface SourceMapRelease {
  release: string
  files: string[]
  /** The time of the last upload. */
  uploadedAt: string
}

/** Where the source maps of each release are kept (`benchdog sourcemaps upload`). */
export interface SourceMapStore {
  /** Adds a source map, or replaces the one of the same release and file. */
  putSourceMap(environment: string, map: SourceMap): Promise<void>
  /** The source maps of a release. */
  sourceMaps(environment: string, release: string): Promise<SourceMap[]>
  /** The releases with source maps, the newest upload first. */
  sourceMapReleases(environment: string): Promise<SourceMapRelease[]>
}

/** One consent choice, as the consent log keeps it (OBSERVE.md section 3). */
export interface ConsentEntry {
  environment: string
  at: string
  /** The actor id, else the anonymous id, else `''` (the cookieless mode). */
  subject: string
  actor: string | null
  anonymousId: string | null
  choice: { analytics?: boolean; replay?: boolean; marketing?: boolean } | null
  gpc: boolean
  /** The version of the consent settings that the user saw. */
  version: string
}

/** An alias: `identify()` says that an anonymous id is an actor. */
export interface AliasEntry {
  environment: string
  at: string
  anonymousId: string
  actor: string
}

/** All that Observe keeps about one person, for a GDPR or CCPA request. */
export interface SubjectExport {
  subject: string
  /** The subject, and the ids that an alias links to it. */
  ids: string[]
  consent: ConsentEntry[]
  aliases: AliasEntry[]
  events: LogRecord[]
}

/** The consent log, the aliases, and export and delete for each person. */
export interface PrivacyStore {
  recordConsent(entry: ConsentEntry): Promise<void>
  alias(entry: AliasEntry): Promise<void>
  exportSubject(environment: string, subject: string): Promise<SubjectExport>
  /** Deletes the events, logs, spans, aliases and consent entries of the subject and its ids. */
  deleteSubject(environment: string, subject: string): Promise<void>
}

/** A metric of an experiment (OBSERVE.md section 10): an aggregate of one event for each unit. */
export interface Metric {
  id: string
  /** The event name. */
  event: string
  /** `count` of events, `sum` of a number property, or `conversion` (1 when there is an event). */
  aggregate: 'count' | 'sum' | 'conversion'
  /** The property for `sum`. */
  property?: string
  /** The days after the exposure that count. The same days before it give the CUPED covariate. */
  windowDays: number
  /** The good direction of the metric. */
  direction: 'increase' | 'decrease'
}

/** An experiment: a variant flag, a primary metric, guardrail metrics and a minimum effect. */
export interface Experiment {
  key: string
  flag: string
  /** The control variation. */
  control: string
  /** The variations that the experiment compares with the control. */
  treatments: string[]
  /** The planned share of each variation, for the sample ratio check. Default: equal. */
  weights?: Record<string, number>
  primary: Metric
  guardrails: Metric[]
  /** The smallest absolute effect on the primary metric that matters. */
  minimumEffect: number
  /** Default 0.05. */
  alpha?: number
  status: 'draft' | 'running' | 'stopped'
  startedAt?: string
  /** Why the experiment stopped, for example a guardrail. */
  stoppedReason?: string
}

/** The query of {@link ObserveStore.experimentUnits}. */
export interface ExperimentQuery extends TimeRange {
  flag: string
  metric: Metric
}

/**
 * One unit (an actor id, else an anonymous id) of an experiment: its first variation, and the
 * metric after the exposure (`value`) and before it (`pre`).
 */
export interface ExperimentUnit {
  unit: string
  variant: string
  value: number
  pre: number
}
