import {
  FINGERPRINT_ATTRIBUTE,
  MAX_ISSUE_HOUR_ISSUES,
  captureErrors,
  checkPattern,
  MemoryApprovalStore,
  MemoryChangeFeed,
  applyDueSchedules,
  auditCsv,
  clientPayload,
  alertTransition,
  evaluate,
  issueState,
  publicChannel,
  staleFlags,
  verifyAuditChain,
  codeOrigin,
  checkGuard,
  exposure,
  haltedFlag,
  lastExposureChange,
  rollbackFlag,
  rolloutComplete,
} from '@benchdog-ts/core'
import { analyzeMetric, sampleRatio } from '@benchdog-ts/stats'
import type {
  CodeFrame,
  CodeHostKind,
  ReleaseCodeRecord,
  Actor,
  Approval,
  ApprovalState,
  ApprovalStore,
  UsageStore,
  AuditAction,
  AuditInput,
  AuditSource,
  ChangeFeed,
  Change,
  Expression,
  Flag,
  FlagSet,
  ObserveRules,
  FlagStore,
  Gate,
  GroupRegistry,
  ObserveConfigStore,
  ObserveStore,
  PrivacyStore,
  EventsFile,
  Experiment,
  AlertChannel,
  AlertRule,
  IssueState,
  IssueStatus,
  HourCount,
  LogRecord,
  ObserveConfig,
  Metric,
  ReplayQuery,
  ReplaySignal,
  SourceMapStore,
  AuditEntry,
  Guard,
  GuardHealth,
  MetricStore,
} from '@benchdog-ts/core'

import { channelProblem, deliver, ruleProblem } from './alerts.js'
import type { AlertEmail, AlertLine } from './alerts.js'
import { applySourceMaps, checkSourceMap, codeContext, stackFrames } from './sourcemaps.js'
import type { CodeContext, StackMap } from './sourcemaps.js'
import {
  MAX_TRACE_SPANS,
  mapSpanOrigin,
  mapperOf,
  readCodeQuery,
  recordFrames,
  releaseCodeInfo,
} from './code.js'
import type { ReleaseCodeInfo } from './code.js'
import { releaseCodeProblem, releaseCodeRecord } from './release-code.js'
import { guardProblem, readSamples, storedGuard } from './guards.js'
import {
  validateEventsFile,
  validateExpression,
  validateFlag,
  validateObserveRules,
} from './validators.js'

/** A dashboard role in one environment. */
export type Role = 'viewer' | 'editor' | 'approver' | 'admin'

/** The signed-in user, as the host sees it. */
export interface User {
  id: string
  name?: string
}

/** An environment of the host. The order is the promotion order. */
export interface EnvironmentConfig {
  name: string
  protected?: boolean
  promotesTo?: string | null
}

/** One place where code names a flag key. `file` is relative to the root, with `/`. */
export interface Reference {
  file: string
  line: number
  text: string
}

/** The code references, as `benchdog refs --json` prints them. */
export interface References {
  /** The absolute directory that the search started from. */
  root: string
  generatedAt: string
  /** The references for each flag key. An empty list means that no code uses the flag. */
  references: Record<string, Reference[]>
}

/** A group that the dashboard shows. `key` is the name in `gates.groups`. */
export interface GroupInfo {
  key: string
  description?: string
}

/** A type of actor. `type` is the part of an actor id before the colon: `user` in `user:42`. */
export interface ActorTypeInfo {
  type: string
  label?: string
}

/** An actor that a lookup found. `id` is a full actor id, for example `user:42`. */
export interface ActorMatch {
  id: string
  name?: string
  note?: string
}

/** A lookup has `q` (a text search) or `ids` (exact actor ids), not the two together. */
export interface ActorQuery {
  q?: string
  ids?: string[]
  /** Only actors of this type. */
  type?: string
  /** The largest number of actors that the caller uses: 1 through 50. */
  limit: number
}

/** What the dashboard shows about groups and actors. It does not change evaluation. */
export interface AudienceOptions {
  /** Descriptions for groups. A group in `options.groups` that is not here still shows. */
  groups?: GroupInfo[]
  actorTypes?: ActorTypeInfo[]
  /** Finds actors for the actor field of the dashboard: by text (`q`), or by exact ids (`ids`). */
  lookupActors?(query: ActorQuery, user: User): Promise<ActorMatch[]> | ActorMatch[]
}

/** Options for {@link createAdminApi}. */
export interface AdminApiOptions {
  store: FlagStore
  environments: EnvironmentConfig[]
  /** Finds the signed-in user from the request (a session cookie, a token). */
  authenticate(request: Request): Promise<User | null> | User | null
  /** The user's role in an environment, or `null` for no access. */
  roleFor(user: User, environment: string): Promise<Role | null> | Role | null
  /** The actor for `GET /client`. Default: `{ id: user.id }`, or no actor. */
  actorFor?(request: Request, user: User | null): Promise<Actor | undefined> | Actor | undefined
  /** Each write publishes here. `GET /stream` listens here. */
  feed?: ChangeFeed
  groups?: GroupRegistry
  /**
   * The Observe rules for `GET /client` (OBSERVE.md section 7). shortcut: the host gives them in
   * config, and no route writes them. Phase 20 or 21 stores them, with audit and a dashboard form.
   */
  observeRules?: ObserveRules
  /**
   * The Observe data for the query routes (`GET /observe/...`): a `ClickHouseObserveStore` or a
   * `MemoryObserveStore` from `@benchdog-ts/observe`. Without it, the query routes give 404.
   */
  observe?: ObserveStore
  /**
   * Where the Observe rules and the events file are kept, with their audit log: a
   * `MemoryObserveConfigStore`, or a `ClickHouseObserveConfigStore` from `@benchdog-ts/observe`.
   * With it, `GET /client` serves the stored rules, and `observeRules` is not used.
   */
  observeConfig?: ObserveConfigStore
  /**
   * The consent log and the aliases, for `POST /observe/consent`, `POST /observe/identify` and
   * the export and delete routes (GDPR and CCPA requests). The Observe stores of
   * `@benchdog-ts/observe` are privacy stores too.
   */
  privacy?: PrivacyStore
  /**
   * The source maps of each release, for `benchdog sourcemaps upload` and the stack traces of the
   * issue routes. The Observe stores of `@benchdog-ts/observe` are source map stores too.
   */
  sourceMaps?: SourceMapStore
  /**
   * More code hosts for the code links, by host name, with the kind of their links
   * (`observe.codeHosts` of the server config). github.com, gitlab.com and bitbucket.org are
   * always allowed (OBSERVE.md section 11.5, NFR-4 of the code links PRD).
   */
  codeHosts?: Record<string, CodeHostKind>
  /** The groups, the actor types and the actor lookup for `GET /audience` and `GET /actors`. */
  audience?: AudienceOptions
  /** The path where the API is mounted, for example `/benchdog/api`. */
  basePath?: string
  /** The backend name in `GET /capabilities`. */
  backend?: string
  /** The interval of the keep-alive comment on `GET /stream`. Default 25 seconds. */
  keepAliveMs?: number
  /** Where approval requests for protected environments are kept. Default: in memory. */
  approvals?: ApprovalStore
  /**
   * The secret for `POST /cron/schedules` (`Authorization: Bearer <secret>`). Without it, the
   * cron route is off.
   */
  cronSecret?: string
  /** Sends the email of an alert channel. Without it, an email channel is refused. */
  sendEmail?: (email: AlertEmail) => Promise<void>
  /** The fetch that sends Slack and webhook alerts. Default `globalThis.fetch`. */
  alertFetch?: (url: string, init: RequestInit) => Promise<Response>
  /**
   * Where the metric samples and the guards of rollouts are kept, for `POST /metrics`, the guard
   * routes and the guard check of `POST /cron/rollouts`. A `MemoryMetricStore`, or a
   * `KyselyMetricStore` from `@benchdog-ts/kysely`. Without it, these routes give 404.
   */
  metrics?: MetricStore
  /** Where flag usage is kept, for `GET /usage` and the stale-flag report. */
  usage?: UsageStore
  /** A flag is stale after this many days. Default 30. */
  staleDays?: number
  /**
   * The code references for `GET /references`: the object that `benchdog refs --json` prints,
   * or an async function that gives it at request time (for example, it reads a file). In
   * production the source code is usually not on the server, so run
   * `benchdog refs --json > benchdog-refs.json` at build time. Without it, `GET /references`
   * gives 404.
   */
  references?: References | (() => Promise<References>)
  /**
   * The Benchdog Authz admin routes under `/authz` (roles, grants, effective permissions,
   * explain, audit, approvals). Make it with `authzAdmin()` from `@benchdog-ts/admin-api/authz`.
   */
  authz?: AuthzAdminHandler
}

/** The context that `createAdminApi` gives to the authz routes. */
export interface AuthzAdminContext {
  user: User | null
  environments: EnvironmentConfig[]
  roleFor(user: User, environment: string): Promise<Role | null> | Role | null
}

/** The handler of the `/authz` routes (`@benchdog-ts/admin-api/authz`). */
export interface AuthzAdminHandler {
  handle(request: Request, path: string, url: URL, context: AuthzAdminContext): Promise<Response>
  /** The dogfood: is the dashboard permission allowed in the environment (ADR 0105)? */
  allows?(
    user: User,
    permission: DashboardPermission,
    environment: string,
    context: AuthzAdminContext,
  ): Promise<boolean>
}

/** The permissions of the dashboard and the admin API (ADR 0105). */
export const DASHBOARD_PERMISSIONS = [
  'flag.read',
  'flag.write',
  'flag.kill',
  'flag.promote',
  'approval.approve',
  'audit.read',
  'segment.write',
  'authz.role.write',
  'authz.grant.write',
  'authz.user.manage',
  'observe.read',
  'observe.write',
  'observe.admin',
] as const

export type DashboardPermission = (typeof DASHBOARD_PERMISSIONS)[number]

const VIEWER: DashboardPermission[] = ['flag.read', 'audit.read', 'observe.read']
const EDITOR: DashboardPermission[] = [
  ...VIEWER,
  'flag.write',
  'flag.kill',
  'flag.promote',
  'segment.write',
  'observe.write',
]

/** The Observe permission for each role that an Observe route needs. */
const OBSERVE_PERMISSION: Record<Role, DashboardPermission> = {
  viewer: 'observe.read',
  editor: 'observe.write',
  approver: 'observe.write',
  admin: 'observe.admin',
}

/** The four built-in roles and their permissions. Each role has the permissions of the roles below it. */
export const DASHBOARD_ROLES: Record<Role, DashboardPermission[]> = {
  viewer: VIEWER,
  editor: EDITOR,
  approver: [...EDITOR, 'approval.approve'],
  admin: [...DASHBOARD_PERMISSIONS],
}

type Code =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PRECONDITION_FAILED'
  | 'INVALID'
  | 'CAPABILITY_MISSING'

class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: Code,
    message: string,
  ) {
    super(message)
  }
}

const RANK: Record<Role, number> = { viewer: 1, editor: 2, approver: 3, admin: 4 }
const SOURCES = new Set<AuditSource>(['dashboard', 'cli'])

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })

const problem = (p: Problem) =>
  new Response(
    JSON.stringify({ type: 'about:blank', title: p.message, status: p.status, code: p.code }),
    { status: p.status, headers: { 'content-type': 'application/problem+json' } },
  )

const invalid = (message: string) => new Problem(422, 'INVALID', message)

/** The `state` of `GET /environments/:env/approvals`, and the stored states of each. */
const APPROVAL_STATES = new Map<string, ApprovalState[]>([
  ['pending', ['pending']],
  ['applied', ['applied']],
  ['rejected', ['rejected']],
  ['decided', ['applied', 'rejected']],
])

const readReason = (value: unknown): string => {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 1000) {
    throw invalid('A reason (1 to 1000 characters) is required')
  }
  return value
}

const readBody = async (request: Request): Promise<Record<string, unknown>> => {
  try {
    const body: unknown = await request.json()
    if (body && typeof body === 'object' && !Array.isArray(body))
      return body as Record<string, unknown>
  } catch {
    // Falls through to the error below.
  }
  throw invalid('The body must be a JSON object')
}

/** Each variation key that a flag names must exist (SPEC section 5.3). */
function checkVariations(flag: Flag): void {
  const keys = new Set((flag.variations ?? [{ key: 'off' }, { key: 'on' }]).map(v => v.key))
  const named = [
    flag.offVariation ?? 'off',
    flag.onVariation ?? 'on',
    ...serveKeys(flag.fallthrough),
    ...(flag.rules ?? []).flatMap(rule => serveKeys(rule.serve)),
    ...(flag.schedule ?? []).flatMap(step => serveKeys(step.set.fallthrough)),
  ]
  for (const key of named) {
    if (!keys.has(key))
      throw invalid(`The flag names the variation "${key}", which it does not have`)
  }
}

/** Each prerequisite must name a flag of the set, and a variation of that flag. */
function checkPrerequisites(flag: Flag, set: FlagSet): void {
  for (const { flag: key, variation } of flag.prerequisites ?? []) {
    const other = set.flags[key]
    if (!other) throw invalid(`The prerequisite flag "${key}" does not exist`)
    const keys = (other.variations ?? [{ key: 'off' }, { key: 'on' }]).map(v => v.key)
    if (!keys.includes(variation))
      throw invalid(`The flag "${key}" has no variation "${variation}"`)
  }
}

const serveKeys = (serve: Flag['fallthrough']): string[] =>
  !serve ? [] : 'variation' in serve ? [serve.variation] : serve.rollout.map(r => r.variation)

/** Does the expression call `Segment` with this name? */
function usesSegment(expression: Expression | undefined, name: string): boolean {
  if (expression === null || expression === undefined || typeof expression !== 'object')
    return false
  return Object.entries(expression).some(([fn, args]) => {
    const list = Array.isArray(args) ? args : [args]
    if (fn === 'Segment' && list[0] === name) return true
    return list.some(arg => usesSegment(arg, name))
  })
}

function segmentUsers(set: FlagSet, name: string): string[] {
  const flags = Object.values(set.flags)
    .filter(flag =>
      [
        flag.gates?.expression,
        ...(flag.rules ?? []).map(r => r.expression),
        ...(flag.schedule ?? []).map(s => s.set.gates?.expression),
      ].some(e => usesSegment(e, name)),
    )
    .map(flag => `flag "${flag.key}"`)
  const segments = Object.entries(set.segments ?? {})
    .filter(([other, e]) => other !== name && usesSegment(e, name))
    .map(([other]) => `segment "${other}"`)
  return [...flags, ...segments]
}

/** The longest time range of an Observe query: 400 days. */
const MAX_RANGE_MS = 400 * 86_400_000

/** The `from` and `to` query parameters of an Observe route. */
function readRange(url: URL): { from: string; to: string } {
  const from = url.searchParams.get('from')
  const to = url.searchParams.get('to')
  if (!from || !to) throw invalid('"from" and "to" are required (ISO 8601 times)')
  const start = Date.parse(from)
  const end = Date.parse(to)
  if (Number.isNaN(start) || Number.isNaN(end))
    throw invalid('"from" and "to" must be ISO 8601 times')
  if (start >= end) throw invalid('"from" must be before "to"')
  if (end - start > MAX_RANGE_MS) throw invalid('The time range must be 400 days or less')
  return { from: new Date(start).toISOString(), to: new Date(end).toISOString() }
}

/** The longest range of a distinct count or an hour aggregate (NFR-2 of the console API data PRD). */
const MAX_AGGREGATE_RANGE_MS = 7 * 86_400_000

/** `from` and `to` of an aggregate route: 7 days or less, else 422. */
function readAggregateRange(url: URL): { from: string; to: string } {
  const range = readRange(url)
  if (Date.parse(range.to) - Date.parse(range.from) > MAX_AGGREGATE_RANGE_MS) {
    throw invalid('The time range must be 7 days or less')
  }
  return range
}

/** The most bytes of events that `GET /observe/replays/:id` gives (NFR-1 of the replay PRD). */
const MAX_REPLAY_BYTES = 20 * 1024 * 1024

/** A time after each record: the end of a range with no end. */
const FAR_FUTURE = '9999-12-31T00:00:00.000Z'

const REPLAY_SIGNALS: readonly ReplaySignal[] = ['error', 'failed', 'rage', 'dead']

/**
 * The query of `GET /observe/replays`: `from` and `to`, or `days` (1, 7 or 30; default 7), and
 * the filters `q`, `signal` (more than one is AND) and `minDurationMs`.
 */
function readReplayQuery(url: URL): ReplayQuery {
  const p = url.searchParams
  let range: { from: string; to: string }
  if (p.has('from') || p.has('to')) {
    range = readRange(url)
  } else {
    const days = Number(p.get('days') ?? 7)
    if (![1, 7, 30].includes(days)) throw invalid('"days" must be 1, 7 or 30')
    const to = Date.now()
    range = {
      from: new Date(to - days * 86_400_000).toISOString(),
      to: new Date(to + 1).toISOString(),
    }
  }
  const signals = p.getAll('signal')
  if (signals.some(s => !REPLAY_SIGNALS.includes(s as ReplaySignal))) {
    throw invalid('"signal" must be error, failed, rage or dead')
  }
  const query: ReplayQuery = { ...range }
  if (signals.length) query.signals = signals as ReplaySignal[]
  const q = p.get('q')?.trim()
  if (q) query.q = q
  if (p.has('minDurationMs')) {
    const min = Number(p.get('minDurationMs'))
    if (!Number.isInteger(min) || min < 0) {
      throw invalid('"minDurationMs" must be a whole number of 0 or more')
    }
    query.minDurationMs = min
  }
  return query
}

/** One error record of an issue, as `GET /observe/issues/:fingerprint` gives it. */
export interface IssueEvent {
  timestamp: string
  traceId: string
  spanId: string
  serviceName: string
  /** `service.version`, or `''`. */
  release: string
  /** `url.path` of a browser error, or `''`. */
  path: string
  type: string
  message: string
  /** The stack trace, with the source maps of the release applied. */
  stack: string
  /** The breadcrumbs before the error, oldest first. */
  breadcrumbs: string[]
  /** The session replay of the error (`benchdog.replay.id`), or `''`. */
  replayId: string
  /** `user.id` of the record, or `''` (FR-5 of the console API data PRD). */
  userId: string
  /**
   * `user_agent.name` and `user_agent.version` of the record, for example `Safari 18`, or `''`
   * (FR-6 of the console API data PRD, OBSERVE.md section 8.4).
   */
  browser: string
  /** The 5 lines of original code at the first mapped frame of the stack, or `null`. */
  code: CodeContext | null
  /**
   * The frames: `benchdog.frames` of a backend SDK, else the frames of the mapped stack. The
   * frame of `code` has its context lines.
   */
  frames: CodeFrame[]
  /**
   * The code metadata of the service and release of the event, or `null`. `release` stays the
   * name of the release, for old clients.
   */
  releaseCode: ReleaseCodeInfo | null
  /** The exception records of other services in the same trace, oldest first. */
  causes: IssueCause[]
}

/** An exception record of another service in the trace of an issue event. */
export interface IssueCause {
  service: string
  /** `service.version` of the cause, or `''`. */
  release: string
  /** The code metadata of the service and release of the cause, so its frames link. */
  releaseCode: ReleaseCodeInfo | null
  type: string
  message: string
  spanId: string
  fingerprint: string
  frames: CodeFrame[]
}

const ISSUE_STATES: readonly IssueState[] = ['open', 'resolved', 'ignored']

const readBreadcrumbs = (text: string | undefined): string[] => {
  try {
    const list: unknown = JSON.parse(text ?? '[]')
    return Array.isArray(list) ? list.map(String) : []
  } catch {
    return []
  }
}

/** The days of the default range of the issue routes: the retention of the logs. */
const ISSUE_DAYS = 14

/** The `from` and `to` of an issue route. Default: the last {@link ISSUE_DAYS} days. */
/**
 * The error records of each issue in the 24 hours before `to` (FR-5 of the console API data PRD).
 * The function gives the 24 hour buckets of an issue, oldest first, with 0 for an hour with no
 * record. It gives `null` for an issue that the store did not count: the store counts at most
 * {@link MAX_ISSUE_HOUR_ISSUES} issues.
 */
async function issueDay(observe: ObserveStore, env: string, to: string) {
  const last = Math.floor((Date.parse(to) - 1) / 3_600_000) * 3600
  const first = last - 23 * 3600
  const rows = await observe.issueHours(env, { from: new Date(first * 1000).toISOString(), to })
  const byIssue = new Map<string, Map<number, number>>()
  for (const r of rows) {
    const hours = byIssue.get(r.fingerprint) ?? new Map<number, number>()
    byIssue.set(r.fingerprint, hours.set(r.bucket, r.count))
  }
  const full = byIssue.size >= MAX_ISSUE_HOUR_ISSUES
  return (fingerprint: string): HourCount[] | null => {
    const hours = byIssue.get(fingerprint)
    if (!hours && full) return null
    return Array.from({ length: 24 }, (_, i) => {
      const bucket = first + i * 3600
      return { bucket, count: hours?.get(bucket) ?? 0 }
    })
  }
}

function issueRange(url: URL): { from: string; to: string } {
  if (url.searchParams.has('from') || url.searchParams.has('to')) return readRange(url)
  const to = Date.now()
  return {
    from: new Date(to - ISSUE_DAYS * 86_400_000).toISOString(),
    to: new Date(to + 1).toISOString(),
  }
}

/** The smallest salt for a hash rule: the Collector `hmac-sha256` needs a key of 32 bytes. */
const MIN_SALT_BYTES = 32

/** A new salt: 32 random bytes as 64 lowercase hex characters. */
const newSalt = (): string =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('')

/** Checks the rules of `PUT /observe/rules`, and gives a salt to a hash rule that has none. */
function readRules(value: unknown): ObserveRules {
  if (!validateObserveRules(value)) {
    const first = validateObserveRules.errors?.[0]
    throw invalid(
      `The rules are not valid: ${first?.instancePath || '/'} ${first?.message ?? ''}`.trim(),
    )
  }
  const rules = value as ObserveRules
  const captureProblems = captureErrors(rules.capture)
  if (captureProblems.length > 0) throw invalid(captureProblems.join(' '))
  for (const rule of rules.redact ?? []) {
    if (rule.pattern === undefined) continue
    const errors = checkPattern(rule.pattern)
    if (errors.length > 0) throw invalid(`The pattern of rule "${rule.id}": ${errors.join(' ')}`)
  }
  if (!(rules.redact ?? []).some(r => r.action === 'hash')) return rules
  if (rules.salt === undefined) return { ...rules, salt: newSalt() }
  if (new TextEncoder().encode(rules.salt).length < MIN_SALT_BYTES) {
    throw invalid(
      'The salt must have 32 bytes or more, because the Collector hash needs it. Leave it out, and the server makes one.',
    )
  }
  return rules
}

/** A consent choice in a request body: `null`, or an object of booleans (OBSERVE.md section 3). */
function readChoice(
  value: unknown,
): { analytics?: boolean; replay?: boolean; marketing?: boolean } | null {
  if (value === null) return null
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([k, v]) => ['analytics', 'replay', 'marketing'].includes(k) && typeof v === 'boolean',
    )
  ) {
    return value as { analytics?: boolean; replay?: boolean; marketing?: boolean }
  }
  throw invalid(
    '"choice" must be null, or an object with the booleans analytics, replay and marketing',
  )
}

/** The actor of the writes that a guardrail makes (as `SCHEDULER_ACTOR` for schedules). */
export const EXPERIMENTS_ACTOR = 'benchdog:experiments'

/** The system actor of the halts and of `rollout.completed` (`POST /cron/rollouts`). */
export const GUARDS_ACTOR = 'benchdog:guards'

/** The system actor of the alert check (`POST /observe/alerts/check`). */
export const ALERTS_ACTOR = 'benchdog:alerts'

/** The Observe config for a viewer: each alert channel with no secret and a masked target. */
const viewerConfig = (config: ObserveConfig): ObserveConfig => ({
  ...config,
  alerts: {
    ...config.alerts,
    channels: config.alerts.channels.map(c => publicChannel(c)!),
  },
})

/** 32 random bytes as hex: the key of a webhook channel. */
const newWebhookSecret = (): string =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('')

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

function readMetric(value: unknown, name: string): Metric {
  const m = value as Partial<Metric> | null
  if (!m || typeof m !== 'object') throw invalid(`"${name}" must be a metric`)
  if (!isText(m.id) || !isText(m.event)) throw invalid(`"${name}" needs an id and an event`)
  if (!['count', 'sum', 'conversion'].includes(m.aggregate as string)) {
    throw invalid(`The aggregate of "${m.id}" must be count, sum or conversion`)
  }
  if (m.aggregate === 'sum' && !isText(m.property))
    throw invalid(`The sum "${m.id}" needs a property`)
  if (!Number.isInteger(m.windowDays) || m.windowDays! < 1 || m.windowDays! > 90) {
    throw invalid(`The window of "${m.id}" must be 1 to 90 days`)
  }
  if (m.direction !== 'increase' && m.direction !== 'decrease') {
    throw invalid(`The direction of "${m.id}" must be increase or decrease`)
  }
  return m as Metric
}

/** Checks an experiment of `PUT /observe/experiments/:key` against the flags of the environment. */
function readExperiment(value: unknown, key: string, set: FlagSet): Experiment {
  const e = value as Partial<Experiment> | null
  if (!e || typeof e !== 'object') throw invalid('"experiment" is required')
  if (e.key !== key) throw invalid(`The body key "${String(e.key)}" is not the path key "${key}"`)
  const flag = isText(e.flag) ? set.flags[e.flag] : undefined
  if (!flag) throw invalid(`The flag "${String(e.flag)}" does not exist`)
  const variations = (flag.variations ?? [{ key: 'off' }, { key: 'on' }]).map(v => v.key)
  if (!Array.isArray(e.treatments) || e.treatments.length === 0) {
    throw invalid('"treatments" needs one variation or more')
  }
  for (const v of [e.control, ...e.treatments]) {
    if (!isText(v) || !variations.includes(v)) {
      throw invalid(`The flag "${flag.key}" has no variation "${String(v)}"`)
    }
  }
  readMetric(e.primary, 'primary')
  if (!Array.isArray(e.guardrails)) throw invalid('"guardrails" must be a list')
  e.guardrails.forEach((g, i) => readMetric(g, `guardrails/${i}`))
  if (typeof e.minimumEffect !== 'number' || !(e.minimumEffect > 0)) {
    throw invalid('"minimumEffect" must be a number above 0')
  }
  if (!['draft', 'running', 'stopped'].includes(e.status as string)) {
    throw invalid('"status" must be draft, running or stopped')
  }
  return e as Experiment
}

/** The text of `GET /flags/:key/check` for each step that can decide an evaluation. */
const CHECK_REASONS: Record<Gate, string> = {
  disabled: 'The flag is off',
  prerequisite: 'A prerequisite flag does not have the necessary variation',
  boolean: 'The flag is on for each actor',
  actor: 'The actor is in the actor list',
  group: 'The actor is in a group of the flag',
  expression: 'The actor matches the expression, with no attributes',
  rule: 'A rule matches',
  percentageOfActors: 'The actor is in the percentage of actors',
  percentageOfTime: 'The percentage of time gate is on for this request',
  fallthrough: 'No gate matches',
}

/**
 * Creates the Benchdog admin and client API (`spec/openapi.yaml`) as one Fetch handler:
 * `(request: Request) => Promise<Response>`.
 */
export function createAdminApi(options: AdminApiOptions): (request: Request) => Promise<Response> {
  const { store, environments } = options
  const feed = options.feed ?? new MemoryChangeFeed()
  const approvals = options.approvals ?? new MemoryApprovalStore()
  const basePath = (options.basePath ?? '').replace(/\/$/, '')
  const keepAliveMs = options.keepAliveMs ?? 25_000
  const known = new Map(environments.map(e => [e.name, e]))

  const environment = (name: string): string => {
    if (!known.has(name)) throw new Problem(404, 'NOT_FOUND', `No environment "${name}"`)
    return name
  }

  const authzContext = (user: User | null): AuthzAdminContext => ({
    user,
    environments,
    roleFor: options.roleFor,
  })

  const signedIn = async (request: Request): Promise<User> => {
    const user = await options.authenticate(request)
    if (!user) throw new Problem(401, 'UNAUTHENTICATED', 'Sign in first')
    return user
  }

  /**
   * The check of a route. With Authz (`options.authz.allows`), the admin API checks the
   * dashboard permission with Authz (ADR 0105). Else the role of `roleFor` must have it.
   */
  const need = async (user: User, env: string, role: Role, permission: DashboardPermission) => {
    const authz = options.authz
    if (authz?.allows) {
      if (!(await authz.allows(user, permission, env, authzContext(user))))
        throw new Problem(403, 'FORBIDDEN', `This needs ${permission} in ${env}`)
      return
    }
    const actual = await options.roleFor(user, env)
    if (!actual || RANK[actual] < RANK[role]) {
      throw new Problem(403, 'FORBIDDEN', `This needs the ${role} role in ${env}`)
    }
  }

  /** A user with a role in one environment or more: for a read that has no environment. */
  const anyRole = async (user: User) => {
    const roles = await Promise.all(environments.map(e => options.roleFor(user, e.name)))
    if (!roles.some(Boolean)) throw new Problem(403, 'FORBIDDEN', 'This needs a role')
  }

  /** The `environment` query parameter of the audience routes. */
  const queryEnvironment = (url: URL): string => {
    const name = url.searchParams.get('environment')
    if (!name) throw invalid('"environment" is required')
    return environment(name)
  }

  /** The Observe store, and the environment of the query, for a viewer of it. */
  const observeQuery = async (request: Request, url: URL) => {
    const user = await signedIn(request)
    const { observe } = options
    if (!observe) throw new Problem(404, 'NOT_FOUND', 'Observe is not configured')
    const env = queryEnvironment(url)
    await need(user, env, 'viewer', 'observe.read')
    return { observe, env }
  }

  /** The Observe config store, for a user with `role` in the environment of the request. */
  const observeConfig = async (request: Request, env: string, role: Role) => {
    const user = await signedIn(request)
    const config = options.observeConfig
    if (!config) throw new Problem(404, 'NOT_FOUND', 'The Observe config is not configured')
    environment(env)
    await need(user, env, role, OBSERVE_PERMISSION[role])
    return { config, user }
  }

  const sourceMapStore = (): SourceMapStore => {
    if (!options.sourceMaps)
      throw new Problem(404, 'NOT_FOUND', 'The source map store is not configured')
    return options.sourceMaps
  }

  /** The source maps of each release of an environment, each read once (for one request). */
  const sourceMapsOf = (env: string): ((release: string) => Promise<StackMap[]>) => {
    const read = new Map<string, Promise<StackMap[]>>()
    return release => {
      if (!release || !options.sourceMaps) return Promise.resolve([])
      if (!read.has(release)) read.set(release, options.sourceMaps.sourceMaps(env, release))
      return read.get(release)!
    }
  }

  /** The code metadata of each release and service. With no config store, there is none. */
  const releaseCodes = async (env: string): Promise<ReleaseCodeRecord[]> =>
    options.observeConfig ? (await options.observeConfig.load(env)).releases : []

  /** The code metadata of the service and release of a record or span, or `null`. */
  const codeOfRelease = (
    stored: ReleaseCodeRecord[],
    service: string,
    resource: Record<string, string>,
  ): ReleaseCodeInfo | null => {
    const release = resource['service.version'] ?? ''
    return releaseCodeInfo(
      stored.find(r => r.release === release && r.service === service),
      resource,
    )
  }

  /** The stack of an error record with the source maps applied, its code and its frames. */
  const errorCode = async (record: LogRecord, maps: (release: string) => Promise<StackMap[]>) => {
    const stack = record.attributes['exception.stacktrace'] ?? ''
    const list = await maps(record.resource['service.version'] ?? '')
    const mapped = list.length ? applySourceMaps(stack, list) : stack
    const code = list.length ? codeContext(stack, list) : null
    return { mapped, code, frames: recordFrames(record.attributes, mapped, code) }
  }

  /** The time of a record in ms (the store gives nanoseconds). */
  const recordMs = (record: LogRecord) =>
    Date.parse(record.timestamp.replace(/(\.\d{3})\d*Z$/, '$1Z'))

  /**
   * The exception records of other services in the trace of an error record, oldest first: so a
   * browser error shows its backend cause (FR-16 of the code links PRD). A trace is short, so
   * the search is the hour before and after the record.
   */
  const causesOf = async (
    observe: ObserveStore,
    env: string,
    record: LogRecord,
    stored: ReleaseCodeRecord[],
    maps: (release: string) => Promise<StackMap[]>,
  ): Promise<IssueCause[]> => {
    if (!record.traceId) return []
    const ms = recordMs(record)
    const others = (
      await observe.logs(env, {
        from: new Date(ms - 3_600_000).toISOString(),
        to: new Date(ms + 3_600_000).toISOString(),
        traceId: record.traceId,
        limit: 500,
      })
    )
      .filter(r => r.attributes[FINGERPRINT_ATTRIBUTE] && r.serviceName !== record.serviceName)
      .reverse()
    return Promise.all(
      others.map(async r => ({
        service: r.serviceName,
        release: r.resource['service.version'] ?? '',
        releaseCode: codeOfRelease(stored, r.serviceName, r.resource),
        type: r.attributes['exception.type'] ?? '',
        message: r.attributes['exception.message'] ?? '',
        spanId: r.spanId,
        fingerprint: r.attributes[FINGERPRINT_ATTRIBUTE]!,
        frames: (await errorCode(r, maps)).frames,
      })),
    )
  }

  /** An error record with the source maps of its release applied, its frames and causes. */
  const issueEvent = async (
    observe: ObserveStore,
    env: string,
    record: LogRecord,
    stored: ReleaseCodeRecord[],
    maps: (release: string) => Promise<StackMap[]>,
  ): Promise<IssueEvent> => {
    const a = record.attributes
    const { mapped, code, frames } = await errorCode(record, maps)
    return {
      timestamp: record.timestamp,
      traceId: record.traceId,
      spanId: record.spanId,
      serviceName: record.serviceName,
      release: record.resource['service.version'] ?? '',
      path: a['url.path'] ?? '',
      type: a['exception.type'] ?? '',
      message: a['exception.message'] ?? '',
      stack: mapped,
      breadcrumbs: readBreadcrumbs(a['benchdog.breadcrumbs']),
      replayId: a['benchdog.replay.id'] ?? '',
      userId: a['user.id'] ?? '',
      browser: a['user_agent.name']
        ? `${a['user_agent.name']} ${a['user_agent.version'] ?? ''}`.trim()
        : '',
      code,
      frames,
      releaseCode: codeOfRelease(stored, record.serviceName, record.resource),
      causes: await causesOf(observe, env, record, stored, maps),
    }
  }

  /** The status that a user set for each issue. With no config store, each issue is open. */
  const issueStatuses = async (env: string): Promise<Map<string, IssueStatus>> => {
    const issues = options.observeConfig ? (await options.observeConfig.load(env)).issues : []
    return new Map(issues.map(i => [i.fingerprint, i]))
  }

  const delivery = {
    fetch: options.alertFetch ?? ((url: string, init: RequestInit) => globalThis.fetch(url, init)),
    ...(options.sendEmail ? { sendEmail: options.sendEmail } : {}),
  }

  /** The signals of a rule at `to`, each with the line of its alert. */
  const alertLines = async (
    observe: ObserveStore,
    env: string,
    config: ObserveConfig,
    rule: AlertRule,
    to: Date,
  ): Promise<AlertLine[]> => {
    const from = new Date(+to - rule.windowMinutes * 60_000).toISOString()
    const range = { from, to: to.toISOString() }
    const window = `${rule.windowMinutes} min`
    const lines: AlertLine[] = []
    const issues = async () => {
      const groups = await observe.issues(env, {
        from: new Date(+to - ISSUE_DAYS * 86_400_000).toISOString(),
        to: to.toISOString(),
      })
      const statuses = new Map(config.issues.map(i => [i.fingerprint, i]))
      return groups.map(g => ({ group: g, state: issueState(g, statuses.get(g.fingerprint)) }))
    }
    for (const c of rule.conditions) {
      if (c.kind === 'issue.new') {
        for (const { group: g } of await issues()) {
          if (Date.parse(g.firstSeen) < Date.parse(from)) continue
          lines.push({
            signal: `issue.new:${g.fingerprint}`,
            message: `New issue: ${g.type}: ${g.message}`,
          })
        }
      } else if (c.kind === 'issue.regressed') {
        for (const { group: g, state } of await issues()) {
          if (state !== 'regressed') continue
          lines.push({
            signal: `issue.regressed:${g.fingerprint}`,
            message: `The issue regressed: ${g.type}: ${g.message}`,
          })
        }
      } else if (c.kind === 'errors') {
        const n = (await observe.alertMetric(env, range, { kind: 'errors' })) ?? 0
        if (n > c.threshold) {
          lines.push({
            signal: 'errors',
            message: `${n} errors in ${window} (more than ${c.threshold})`,
          })
        }
      } else if (c.kind === 'latency') {
        const metric = { kind: 'latency' as const, ...(c.span ? { span: c.span } : {}) }
        const p95 = await observe.alertMetric(env, range, metric)
        if (p95 !== null && p95 > c.thresholdMs) {
          lines.push({
            signal: c.span ? `latency:${c.span}` : 'latency',
            message: `p95 ${c.span ? `of ${c.span} ` : ''}is ${p95} ms in ${window} (above ${c.thresholdMs} ms)`,
          })
        }
      } else if (c.kind === 'vital') {
        const p75 = await observe.alertMetric(env, range, { kind: 'vital', name: c.name })
        if (p75 !== null && p75 > c.threshold) {
          lines.push({
            signal: `vital:${c.name}`,
            message: `p75 ${c.name} is ${p75} in ${window} (above ${c.threshold})`,
          })
        }
      } else {
        for (const e of config.experiments) {
          if (e.status !== 'stopped' || !e.stoppedReason?.startsWith('The guardrail')) continue
          lines.push({
            signal: `guardrail:${e.key}`,
            message: `The experiment ${e.key} stopped: ${e.stoppedReason}`,
          })
        }
      }
    }
    return lines
  }

  const privacyStore = (): PrivacyStore => {
    if (!options.privacy)
      throw new Problem(404, 'NOT_FOUND', 'The Observe privacy store is not configured')
    return options.privacy
  }

  /** The actor of a request from the browser, as for `GET /client`. */
  const browserActor = async (request: Request) => {
    const user = await options.authenticate(request)
    return options.actorFor
      ? await options.actorFor(request, user)
      : user
        ? { id: user.id }
        : undefined
  }

  const bodyEnvironment = (body: Record<string, unknown>) =>
    environment(typeof body.environment === 'string' ? body.environment : environments[0]!.name)

  /** The results of an experiment up to `to` (OBSERVE.md section 10). */
  const experimentResults = async (
    observe: ObserveStore,
    env: string,
    e: Experiment,
    to: string,
  ) => {
    const from = e.startedAt ?? new Date(Date.parse(to) - 30 * 86_400_000).toISOString()
    const alpha = e.alpha ?? 0.05
    const metrics = [
      { metric: e.primary, role: 'primary' as const },
      ...e.guardrails.map(metric => ({ metric, role: 'guardrail' as const })),
    ]
    const analyzed = await Promise.all(
      metrics.map(async ({ metric, role }) => {
        const units = await observe.experimentUnits(env, { flag: e.flag, metric, from, to })
        const comparisons = analyzeMetric({
          control: e.control,
          treatments: e.treatments,
          units,
          tau2: e.minimumEffect ** 2,
          alpha,
          direction: metric.direction,
        })
        return { id: metric.id, role, units, comparisons }
      }),
    )
    const arms: Record<string, number> = {}
    for (const v of [e.control, ...e.treatments].sort()) arms[v] = 0
    for (const u of analyzed[0]!.units) if (u.variant in arms) arms[u.variant]! += 1
    return {
      key: e.key,
      status: e.status,
      from,
      to,
      arms,
      srm: sampleRatio(arms, e.weights),
      metrics: analyzed.map(({ id, role, comparisons }) => ({ id, role, comparisons })),
    }
  }

  const etag = async (env: string) => `"${await store.version(env)}"`

  const checkIfMatch = async (request: Request, env: string) => {
    const expected = request.headers.get('if-match')
    if (expected && expected !== '*' && expected !== (await etag(env))) {
      throw new Problem(412, 'PRECONDITION_FAILED', 'The flag set changed after you read it')
    }
  }

  const auditInput = (
    request: Request,
    user: User,
    reason: string | undefined,
    action?: AuditAction,
  ): AuditInput => {
    const source = request.headers.get('x-benchdog-source') as AuditSource | null
    return {
      actor: { id: user.id, ...(user.name ? { name: user.name } : {}) },
      source: source && SOURCES.has(source) ? source : 'api',
      // Only an export can have no reason (DEC-8 of the console API data PRD).
      ...(reason === undefined ? {} : { reason }),
      ...(action ? { action } : {}),
    }
  }

  const write = async (env: string, change: Change, input: AuditInput) => {
    try {
      await store.write(env, change, input)
    } catch (e) {
      if (e instanceof Error && e.name === 'NotFoundError')
        throw new Problem(404, 'NOT_FOUND', e.message)
      throw e
    }
    await feed.publish(env)
  }

  const metricStore = (): MetricStore => {
    if (!options.metrics) throw new Problem(404, 'NOT_FOUND', 'The metric store is not configured')
    return options.metrics
  }

  /** The health of a guard at `to`: the samples since the last step, inside its window. */
  const guardHealth = async (
    metrics: MetricStore,
    env: string,
    guard: Guard,
    log: AuditEntry[],
    to: number,
  ): Promise<GuardHealth> => {
    const from = Math.max(
      to - guard.windowMinutes * 60_000,
      lastExposureChange(log, guard.flag) ?? 0,
    )
    const totals = await metrics.totals(env, {
      flag: guard.flag,
      metric: guard.metric,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
    })
    return checkGuard(guard, totals)
  }

  /** The cron secret of a cron route. */
  const cronOnly = (request: Request) => {
    const secret = options.cronSecret
    if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
      throw new Problem(401, 'UNAUTHENTICATED', 'The cron secret is wrong or not set')
    }
  }

  /**
   * Applies a change, or, in a protected environment, keeps it as an approval request and
   * answers 202. The kill switch does not use this: it never waits.
   */
  const change = async (
    request: Request,
    user: User,
    env: string,
    next: Change,
    reason: string,
    done: () => Promise<Response>,
    action?: AuditAction,
  ): Promise<Response> => {
    if (known.get(env)?.protected) {
      const approval: Approval = {
        id: globalThis.crypto.randomUUID(),
        environment: env,
        state: 'pending',
        requestedBy: user.id,
        requestedAt: new Date().toISOString(),
        reason,
        decidedBy: null,
        change: next,
      }
      await approvals.create(approval)
      return json(approval, 202)
    }
    await write(env, next, auditInput(request, user, reason, action))
    return done()
  }

  const flagIn = async (env: string, key: string): Promise<Flag> => {
    const flag = (await store.load(env)).flags[key]
    if (!flag) throw new Problem(404, 'NOT_FOUND', `No flag "${key}" in ${env}`)
    return flag
  }

  const stream = (env: string): Response => {
    let cleanup = () => {}
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (text: string) => controller.enqueue(encoder.encode(text))
        send(': connected\n\n')
        const unsubscribe = feed.subscribe(env, () =>
          send(`event: change\ndata: ${JSON.stringify({ environment: env })}\n\n`),
        )
        const timer = setInterval(() => send(': keep-alive\n\n'), keepAliveMs)
        cleanup = () => {
          unsubscribe()
          clearInterval(timer)
        }
      },
      cancel() {
        cleanup()
      },
    })
    return new Response(body, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      },
    })
  }

  type Handler = (request: Request, params: string[], url: URL) => Promise<Response>
  const routes: [string, RegExp, Handler][] = [
    [
      'GET',
      /^\/capabilities$/,
      async request => {
        await signedIn(request)
        return json({
          backend: options.backend ?? 'benchdog',
          capabilities: store.capabilities,
          audience: true,
          observe: Boolean(options.observe),
        })
      },
    ],
    [
      'GET',
      /^\/me$/,
      async request => {
        const user = await signedIn(request)
        const roles: Record<string, Role> = {}
        for (const e of environments) {
          const role = await options.roleFor(user, e.name)
          if (role) roles[e.name] = role
        }
        return json({ user, roles })
      },
    ],
    [
      'GET',
      /^\/references$/,
      async request => {
        await anyRole(await signedIn(request))
        const { references } = options
        if (!references) throw new Problem(404, 'NOT_FOUND', 'Code references are not configured')
        return json(typeof references === 'function' ? await references() : references)
      },
    ],
    [
      'GET',
      /^\/environments$/,
      async request => {
        await signedIn(request)
        return json({
          environments: environments.map(e => ({
            name: e.name,
            protected: e.protected ?? false,
            promotesTo: e.promotesTo ?? null,
          })),
        })
      },
    ],
    [
      'GET',
      /^\/environments\/([^/]+)\/flags$/,
      async (request, [name]) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'viewer', 'flag.read')
        return json(await store.load(env), 200, { etag: await etag(env) })
      },
    ],
    [
      'GET',
      /^\/environments\/([^/]+)\/flags\/([^/]+)$/,
      async (request, [name, key]) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'viewer', 'flag.read')
        return json(await flagIn(env, key!), 200, { etag: await etag(env) })
      },
    ],
    [
      'PUT',
      /^\/environments\/([^/]+)\/flags\/([^/]+)$/,
      async (request, [name, key]) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'editor', 'flag.write')
        const body = await readBody(request)
        const reason = readReason(body.reason)
        if (!validateFlag(body.flag)) {
          const first = validateFlag.errors?.[0]
          throw invalid(
            `The flag is not valid: ${first?.instancePath || '/'} ${first?.message ?? ''}`.trim(),
          )
        }
        const flag = body.flag as Flag
        if (flag.key !== key)
          throw invalid(`The body key "${flag.key}" is not the path key "${key}"`)
        checkVariations(flag)
        checkPrerequisites(flag, await store.load(env))
        await checkIfMatch(request, env)
        return change(request, user, env, { kind: 'putFlag', flag }, reason, async () =>
          json(flag, 200, { etag: await etag(env) }),
        )
      },
    ],
    [
      'DELETE',
      /^\/environments\/([^/]+)\/flags\/([^/]+)$/,
      async (request, [name, key], url) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'editor', 'flag.write')
        const reason = readReason(url.searchParams.get('reason'))
        await checkIfMatch(request, env)
        await flagIn(env, key!)
        return change(
          request,
          user,
          env,
          { kind: 'deleteFlag', key: key! },
          reason,
          async () => new Response(null, { status: 204 }),
        )
      },
    ],
    [
      'POST',
      /^\/environments\/([^/]+)\/flags\/([^/]+)\/kill$/,
      async (request, [name, key]) => {
        const user = await signedIn(request)
        const env = environment(name!)
        const body = await readBody(request)
        const reason = readReason(body.reason)
        const targets = body.allEnvironments === true ? environments.map(e => e.name) : [env]
        await flagIn(env, key!)
        const found: [string, Flag][] = []
        for (const target of targets) {
          const flag = (await store.load(target)).flags[key!]
          if (!flag) continue
          await need(user, target, 'editor', 'flag.kill')
          found.push([target, flag])
        }
        for (const [target, flag] of found) {
          await write(
            target,
            { kind: 'putFlag', flag: { ...flag, enabled: false } },
            auditInput(request, user, reason, 'flag.kill'),
          )
        }
        return json(await flagIn(env, key!))
      },
    ],
    [
      'POST',
      /^\/environments\/([^/]+)\/flags\/([^/]+)\/promote$/,
      async (request, [name, key]) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'viewer', 'flag.read')
        const body = await readBody(request)
        const reason = readReason(body.reason)
        if (typeof body.to !== 'string' || !known.has(body.to))
          throw invalid('"to" must be an environment')
        await need(user, body.to, 'editor', 'flag.promote')
        const flag = await flagIn(env, key!)
        return change(
          request,
          user,
          body.to,
          { kind: 'putFlag', flag },
          reason,
          async () => json(flag),
          'flag.promote',
        )
      },
    ],
    [
      'PUT',
      /^\/environments\/([^/]+)\/segments\/([^/]+)$/,
      async (request, [name, segment]) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'editor', 'segment.write')
        const body = await readBody(request)
        const reason = readReason(body.reason)
        if (!('expression' in body) || !validateExpression(body.expression))
          throw invalid('The expression is not valid')
        return change(
          request,
          user,
          env,
          { kind: 'putSegment', name: segment!, expression: body.expression as Expression },
          reason,
          async () => json({ name: segment, expression: body.expression }),
        )
      },
    ],
    [
      'DELETE',
      /^\/environments\/([^/]+)\/segments\/([^/]+)$/,
      async (request, [name, segment], url) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'editor', 'segment.write')
        const reason = readReason(url.searchParams.get('reason'))
        const users = segmentUsers(await store.load(env), segment!)
        if (users.length > 0)
          throw new Problem(409, 'CONFLICT', `The segment is in use: ${users.join(', ')}`)
        return change(
          request,
          user,
          env,
          { kind: 'deleteSegment', name: segment! },
          reason,
          async () => new Response(null, { status: 204 }),
        )
      },
    ],
    [
      'GET',
      /^\/environments\/([^/]+)\/audit$/,
      async (request, [name], url) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'viewer', 'audit.read')
        const q = url.searchParams
        const limit = Math.min(Math.max(Number(q.get('limit') ?? 50) || 50, 1), 500)
        const before = q.has('before') ? Number(q.get('before')) : Infinity
        const matching = (await store.auditLog(env))
          .reverse()
          .filter(e => e.seq < before)
          .filter(e => !q.has('flag') || e.flag === q.get('flag'))
          .filter(e => !q.has('actor') || e.actor.id === q.get('actor'))
        const entries = matching.slice(0, limit)
        return json({ entries, next: matching.length > limit ? entries.at(-1)!.seq : null })
      },
    ],
    [
      'GET',
      /^\/environments\/([^/]+)\/audit\/export$/,
      async (request, [name], url) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'viewer', 'audit.read')
        const entries = await store.auditLog(env)
        const format = url.searchParams.get('format') ?? 'json'
        if (format === 'csv') {
          return new Response(auditCsv(entries), {
            headers: {
              'content-type': 'text/csv; charset=utf-8',
              'content-disposition': `attachment; filename="benchdog-audit-${env}.csv"`,
            },
          })
        }
        if (format !== 'json') throw invalid('"format" must be csv or json')
        return json(entries, 200, {
          'content-disposition': `attachment; filename="benchdog-audit-${env}.json"`,
        })
      },
    ],
    [
      'GET',
      /^\/environments\/([^/]+)\/audit\/verify$/,
      async (request, [name]) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'viewer', 'audit.read')
        return json(await verifyAuditChain(await store.auditLog(env)))
      },
    ],
    [
      'GET',
      /^\/environments\/([^/]+)\/approvals$/,
      async (request, [name], url) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'viewer', 'flag.read')
        const state = url.searchParams.get('state') ?? 'pending'
        const states = APPROVAL_STATES.get(state)
        if (!states) throw invalid('"state" must be pending, applied, rejected or decided')
        const found = (await approvals.list(env)).filter(a => states.includes(a.state))
        // The decided requests: newest decision first, at most 200 (console API data PRD, FR-7).
        const list =
          state === 'pending'
            ? found
            : found
                .sort((a, b) =>
                  (b.decidedAt ?? b.requestedAt).localeCompare(a.decidedAt ?? a.requestedAt),
                )
                .slice(0, 200)
        return json({ approvals: list.map(a => ({ ...a, decidedAt: a.decidedAt ?? null })) })
      },
    ],
    [
      'POST',
      /^\/environments\/([^/]+)\/approvals\/([^/]+)\/(approve|reject)$/,
      async (request, [name, id, decision]) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'approver', 'approval.approve')
        const reason = readReason((await readBody(request)).reason)
        const approval = await approvals.get(env, id!)
        if (!approval) throw new Problem(404, 'NOT_FOUND', `No approval "${id}"`)
        if (approval.requestedBy === user.id) {
          throw new Problem(403, 'FORBIDDEN', 'A second person must decide a request')
        }
        const decided = await approvals.decide(env, id!, {
          state: decision === 'approve' ? 'approved' : 'rejected',
          decidedBy: user.id,
          decisionReason: reason,
          decidedAt: new Date().toISOString(),
        })
        if (!decided) throw new Problem(409, 'CONFLICT', `The request is already ${approval.state}`)
        if (decision === 'reject') return json(decided)
        await write(
          env,
          decided.change,
          auditInput(
            request,
            user,
            `${approval.reason} (asked by ${approval.requestedBy}; approved: ${reason})`,
            'approval.approve',
          ),
        )
        await approvals.setState(env, id!, 'applied')
        return json({ ...decided, state: 'applied' })
      },
    ],
    [
      'GET',
      /^\/environments\/([^/]+)\/usage$/,
      async (request, [name]) => {
        const user = await signedIn(request)
        const env = environment(name!)
        await need(user, env, 'viewer', 'flag.read')
        const [set, log, usage] = await Promise.all([
          store.load(env),
          store.auditLog(env),
          options.usage?.list(env) ?? Promise.resolve([]),
        ])
        const lastChanged: Record<string, string> = {}
        for (const entry of log) if (entry.flag) lastChanged[entry.flag] = entry.at
        return json({
          flags: staleFlags(set, usage, lastChanged, { days: options.staleDays ?? 30 }),
        })
      },
    ],
    [
      'POST',
      /^\/cron\/schedules$/,
      async request => {
        const secret = options.cronSecret
        if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
          throw new Problem(401, 'UNAUTHENTICATED', 'The cron secret is wrong or not set')
        }
        const applied: Record<string, string[]> = {}
        for (const e of environments) {
          applied[e.name] = await applyDueSchedules(store, e.name)
          if (applied[e.name]!.length) await feed.publish(e.name)
        }
        return json({ applied })
      },
    ],
    [
      'GET',
      /^\/client$/,
      async (request, _params, url) => {
        const user = await options.authenticate(request)
        const env = environment(url.searchParams.get('env') ?? environments[0]!.name)
        const actor = options.actorFor
          ? await options.actorFor(request, user)
          : user
            ? { id: user.id }
            : undefined
        const set = await store.load(env)
        const stored = options.observeConfig ? (await options.observeConfig.load(env)).rules : null
        const rules = stored && Object.keys(stored).length > 0 ? stored : options.observeRules
        return json(
          clientPayload(set, actor ? { actor } : {}, {
            groups: options.groups,
            ...(rules ? { rules } : {}),
          }),
        )
      },
    ],
    [
      'GET',
      /^\/audience$/,
      async (request, _params, url) => {
        const user = await signedIn(request)
        const env = queryEnvironment(url)
        await need(user, env, 'viewer', 'flag.read')
        const { audience = {}, groups: registry = {} } = options
        const descriptions = new Map((audience.groups ?? []).map(g => [g.key, g.description]))
        const flags = new Map<string, string[]>()
        for (const flag of Object.values((await store.load(env)).flags)) {
          for (const key of new Set(flag.gates?.groups ?? [])) {
            flags.set(key, [...(flags.get(key) ?? []), flag.key])
          }
        }
        const keys = new Set([...descriptions.keys(), ...Object.keys(registry), ...flags.keys()])
        const lookup = Boolean(audience.lookupActors)
        return json({
          groups: [...keys].sort().map(key => ({
            key,
            description: descriptions.get(key),
            registered: Object.hasOwn(registry, key),
            flags: (flags.get(key) ?? []).sort(),
          })),
          actorTypes: (audience.actorTypes ?? []).map(t => ({ ...t, lookup })),
          actorLookup: lookup,
        })
      },
    ],
    [
      'GET',
      /^\/actors$/,
      async (request, _params, url) => {
        const user = await signedIn(request)
        await anyRole(user)
        const q = url.searchParams
        if (!q.has('q') && !q.has('ids')) throw invalid('"q" or "ids" is required')
        const ids = q.has('ids') ? q.get('ids')!.split(',').filter(Boolean).slice(0, 50) : undefined
        const asked = Math.trunc(Number(q.get('limit') ?? NaN))
        // With `ids`, the default is one actor for each id.
        const wanted = Number.isFinite(asked) ? asked : ids ? ids.length : 10
        const limit = Math.min(Math.max(wanted, 1), 50)
        const type = q.get('type')
        const query: ActorQuery = {
          ...(ids ? { ids } : { q: q.get('q')! }),
          ...(type ? { type } : {}),
          limit,
        }
        const found = (await options.audience?.lookupActors?.(query, user)) ?? []
        return json({ actors: found.slice(0, limit) })
      },
    ],
    [
      'GET',
      /^\/flags\/([^/]+)\/check$/,
      async (request, [key], url) => {
        const user = await signedIn(request)
        const env = queryEnvironment(url)
        await need(user, env, 'viewer', 'flag.read')
        const id = url.searchParams.get('actor')
        if (!id) throw invalid('"actor" is required')
        const set = await store.load(env)
        const flag = set.flags[key!]
        if (!flag) throw new Problem(404, 'NOT_FOUND', `No flag "${key}" in ${env}`)
        // The actor has an id only, so an expression or a group that reads an attribute sees none.
        const actor = { id }
        const result = evaluate(set, key!, { actor }, null, { groups: options.groups })
        const group = flag.gates?.groups?.find(name => options.groups?.[name]?.(actor) === true)
        const reason =
          result.gate === null
            ? 'The flag is not valid'
            : result.gate === 'group' && group
              ? `The actor is in the group "${group}"`
              : result.gate === 'rule' && result.ruleId
                ? `The rule "${result.ruleId}" matches`
                : CHECK_REASONS[result.gate]
        return json({
          enabled: result.variation !== null && result.variation !== (flag.offVariation ?? 'off'),
          reason,
        })
      },
    ],
    [
      'POST',
      /^\/observe\/consent$/,
      async request => {
        const privacy = privacyStore()
        const body = await readBody(request)
        const env = bodyEnvironment(body)
        const choice = readChoice(body.choice)
        if (typeof body.gpc !== 'boolean') throw invalid('"gpc" must be a boolean')
        if (typeof body.version !== 'string' || !body.version)
          throw invalid('"version" is required')
        const anonymousId =
          typeof body.anonymousId === 'string' && body.anonymousId ? body.anonymousId : null
        const actor = (await browserActor(request))?.id ?? null
        await privacy.recordConsent({
          environment: env,
          at: new Date().toISOString(),
          subject: actor ?? anonymousId ?? '',
          actor,
          anonymousId,
          choice,
          gpc: body.gpc,
          version: body.version,
        })
        return new Response(null, { status: 204 })
      },
    ],
    [
      'POST',
      /^\/observe\/identify$/,
      async request => {
        const privacy = privacyStore()
        const body = await readBody(request)
        const env = bodyEnvironment(body)
        if (typeof body.anonymousId !== 'string' || !body.anonymousId) {
          throw invalid('"anonymousId" is required')
        }
        const actor = await browserActor(request)
        if (!actor) throw new Problem(401, 'UNAUTHENTICATED', 'Sign in first')
        await privacy.alias({
          environment: env,
          at: new Date().toISOString(),
          anonymousId: body.anonymousId,
          actor: actor.id,
        })
        return new Response(null, { status: 204 })
      },
    ],
    [
      'GET',
      /^\/observe\/subjects\/([^/]+)$/,
      async (request, [subject], url) => {
        const user = await signedIn(request)
        const privacy = privacyStore()
        const env = queryEnvironment(url)
        await need(user, env, 'admin', 'observe.admin')
        // The console API data PRD, DEC-8 (WI-7): an export writes an audit entry. The reason is
        // optional, so the callers of today work. A retry writes a second entry.
        const reason = url.searchParams.has('reason')
          ? readReason(url.searchParams.get('reason'))
          : undefined
        const found = await privacy.exportSubject(env, subject!)
        await options.observeConfig?.write(
          env,
          { kind: 'subjectExported', subject: subject! },
          auditInput(request, user, reason),
        )
        return json(found, 200, {
          'content-disposition': `attachment; filename="benchdog-subject.json"`,
        })
      },
    ],
    [
      'DELETE',
      /^\/observe\/subjects\/([^/]+)$/,
      async (request, [subject], url) => {
        const user = await signedIn(request)
        const privacy = privacyStore()
        const env = queryEnvironment(url)
        await need(user, env, 'admin', 'observe.admin')
        const reason = readReason(url.searchParams.get('reason'))
        await privacy.deleteSubject(env, subject!)
        await options.observeConfig?.write(
          env,
          { kind: 'subjectDeleted', subject: subject! },
          auditInput(request, user, reason),
        )
        return new Response(null, { status: 204 })
      },
    ],
    [
      'GET',
      /^\/observe\/experiments$/,
      async (request, _params, url) => {
        const env = queryEnvironment(url)
        const { config } = await observeConfig(request, env, 'viewer')
        return json({ experiments: (await config.load(env)).experiments })
      },
    ],
    [
      'PUT',
      /^\/observe\/experiments\/([^/]+)$/,
      async (request, [key]) => {
        const body = await readBody(request)
        const env = typeof body.environment === 'string' ? body.environment : ''
        if (!env) throw invalid('"environment" is required')
        const { config, user } = await observeConfig(request, env, 'editor')
        const reason = readReason(body.reason)
        const experiment = readExperiment(body.experiment, key!, await store.load(env))
        await config.write(
          env,
          { kind: 'experiment', experiment },
          auditInput(request, user, reason),
        )
        return json(experiment)
      },
    ],
    [
      'GET',
      /^\/observe\/experiments\/([^/]+)\/results$/,
      async (request, [key], url) => {
        const { observe, env } = await observeQuery(request, url)
        const config = options.observeConfig
        const e = (await config?.load(env))?.experiments.find(x => x.key === key)
        if (!e) throw new Problem(404, 'NOT_FOUND', `No experiment "${key}" in ${env}`)
        const to = url.searchParams.get('to') ?? new Date().toISOString()
        if (Number.isNaN(Date.parse(to))) throw invalid('"to" must be an ISO 8601 time')
        return json(await experimentResults(observe, env, e, new Date(to).toISOString()))
      },
    ],
    [
      'POST',
      /^\/observe\/experiments\/check$/,
      async (request, _params, url) => {
        const secret = options.cronSecret
        if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
          throw new Problem(401, 'UNAUTHENTICATED', 'The cron secret is wrong or not set')
        }
        const { observe, observeConfig: config } = options
        if (!observe || !config) throw new Problem(404, 'NOT_FOUND', 'Observe is not configured')
        const to = new Date(url.searchParams.get('to') ?? Date.now()).toISOString()
        const audit: AuditInput = {
          actor: { id: EXPERIMENTS_ACTOR },
          source: 'worker',
          reason: 'A guardrail of an experiment is harmful',
        }
        const stopped: {
          environment: string
          experiment: string
          metric: string
          approval: boolean
        }[] = []
        for (const { name: env } of environments) {
          for (const e of (await config.load(env)).experiments) {
            if (e.status !== 'running') continue
            const results = await experimentResults(observe, env, e, to)
            const bad = results.metrics
              .filter(m => m.role === 'guardrail')
              .flatMap(m =>
                m.comparisons
                  .filter(c => c.harmful)
                  .map(c => ({ metric: m.id, variant: c.variant })),
              )[0]
            if (!bad) continue
            const flag = (await store.load(env)).flags[e.flag]
            let approval = false
            if (flag) {
              const next: Change = {
                kind: 'putFlag',
                flag: { ...flag, fallthrough: { variation: e.control } },
              }
              if (known.get(env)?.protected) {
                await approvals.create({
                  id: globalThis.crypto.randomUUID(),
                  environment: env,
                  state: 'pending',
                  requestedBy: EXPERIMENTS_ACTOR,
                  requestedAt: new Date().toISOString(),
                  reason: `The guardrail "${bad.metric}" of the experiment "${e.key}" is harmful`,
                  decidedBy: null,
                  change: next,
                })
                approval = true
              } else {
                await write(env, next, audit)
              }
            }
            const stoppedReason = `The guardrail "${bad.metric}" is harmful for "${bad.variant}"`
            await config.write(
              env,
              { kind: 'experiment', experiment: { ...e, status: 'stopped', stoppedReason } },
              audit,
            )
            stopped.push({ environment: env, experiment: e.key, metric: bad.metric, approval })
          }
        }
        return json({ stopped })
      },
    ],
    [
      'GET',
      /^\/observe\/issues$/,
      async (request, _params, url) => {
        const { observe, env } = await observeQuery(request, url)
        const state = url.searchParams.get('state')
        if (state !== null && ![...ISSUE_STATES, 'regressed'].includes(state)) {
          throw invalid('"state" must be open, resolved, ignored or regressed')
        }
        const hours = url.searchParams.get('hours')
        if (hours !== null && hours !== '24') throw invalid('"hours" must be 24')
        const range = issueRange(url)
        const [groups, statuses, counts] = await Promise.all([
          observe.issues(env, range),
          issueStatuses(env),
          hours === null ? null : issueDay(observe, env, range.to),
        ])
        const issues = groups
          .map(g => {
            const status = statuses.get(g.fingerprint)
            return {
              ...g,
              state: issueState(g, status),
              status: status ?? null,
              ...(counts ? { hours: counts(g.fingerprint) } : {}),
            }
          })
          .filter(i => state === null || i.state === state)
        return json({ issues })
      },
    ],
    [
      'GET',
      /^\/observe\/issues\/([^/]+)$/,
      async (request, [fingerprint], url) => {
        const { observe, env } = await observeQuery(request, url)
        const range = issueRange(url)
        const limit = Number(url.searchParams.get('limit') ?? 20)
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw invalid('"limit" must be a whole number from 1 to 100')
        }
        const group = (await observe.issues(env, range)).find(g => g.fingerprint === fingerprint)
        if (!group) throw new Problem(404, 'NOT_FOUND', `No issue "${fingerprint}" in ${env}`)
        const [statuses, records, browsers] = await Promise.all([
          issueStatuses(env),
          observe.issueEvents(env, { ...range, fingerprint: fingerprint!, limit }),
          observe.issueBrowsers(env, { ...range, fingerprint: fingerprint! }),
        ])
        const status = statuses.get(fingerprint!)
        const stored = await releaseCodes(env)
        const maps = sourceMapsOf(env)
        return json({
          issue: {
            ...group,
            state: issueState(group, status),
            status: status ?? null,
            browsers,
          },
          events: await Promise.all(records.map(r => issueEvent(observe, env, r, stored, maps))),
          codeHosts: options.codeHosts ?? {},
        })
      },
    ],
    [
      'PUT',
      /^\/observe\/issues\/([^/]+)$/,
      async (request, [fingerprint]) => {
        const body = await readBody(request)
        const env = typeof body.environment === 'string' ? body.environment : ''
        if (!env) throw invalid('"environment" is required')
        const { config, user } = await observeConfig(request, env, 'editor')
        const reason = readReason(body.reason)
        const state = body.state as IssueState
        if (!ISSUE_STATES.includes(state)) {
          throw invalid('"state" must be open, resolved or ignored')
        }
        if (
          body.release !== undefined &&
          (state !== 'resolved' || typeof body.release !== 'string' || !body.release)
        ) {
          throw invalid('"release" is the release with the fix, only for a resolved issue')
        }
        const issue: IssueStatus = {
          fingerprint: fingerprint!,
          state,
          at: new Date().toISOString(),
          ...(typeof body.release === 'string' ? { release: body.release } : {}),
        }
        await config.write(env, { kind: 'issue', issue }, auditInput(request, user, reason))
        return json(issue)
      },
    ],
    [
      'GET',
      /^\/observe\/releases$/,
      async (request, _params, url) => {
        const user = await signedIn(request)
        const maps = sourceMapStore()
        const env = queryEnvironment(url)
        await need(user, env, 'viewer', 'observe.read')
        return json({ releases: await maps.sourceMapReleases(env) })
      },
    ],
    [
      'PUT',
      /^\/observe\/releases\/([^/]+)\/sourcemaps$/,
      async (request, [release]) => {
        const maps = sourceMapStore()
        const body = await readBody(request)
        const env = typeof body.environment === 'string' ? body.environment : ''
        if (!env) throw invalid('"environment" is required')
        const { config, user } = await observeConfig(request, env, 'editor')
        const reason = readReason(body.reason)
        const file = typeof body.file === 'string' ? body.file : ''
        if (!file || /^[a-z][a-z0-9+.-]*:|^\/|[?#]/i.test(file)) {
          throw invalid(
            '"file" is the path of the minified file, with no scheme, host, leading / or query',
          )
        }
        if (typeof body.map !== 'string') throw invalid('"map" is the source map JSON text')
        const mapError = checkSourceMap(body.map)
        if (mapError) throw invalid(mapError)
        await maps.putSourceMap(env, {
          release: release!,
          file,
          map: body.map,
          uploadedAt: new Date().toISOString(),
        })
        await config.write(
          env,
          { kind: 'sourceMap', release: release!, file },
          auditInput(request, user, reason),
        )
        return new Response(null, { status: 204 })
      },
    ],
    [
      'GET',
      /^\/observe\/code\/releases$/,
      async (request, _params, url) => {
        const env = queryEnvironment(url)
        const { config } = await observeConfig(request, env, 'viewer')
        const { releases } = await config.load(env)
        // The release with the newest change first, then the services in order.
        const newest = new Map<string, string>()
        for (const r of releases) {
          if (r.updatedAt > (newest.get(r.release) ?? '')) newest.set(r.release, r.updatedAt)
        }
        const sorted = [...releases].sort((a, b) =>
          a.release !== b.release
            ? (newest.get(b.release) ?? '').localeCompare(newest.get(a.release) ?? '') ||
              a.release.localeCompare(b.release)
            : a.service.localeCompare(b.service),
        )
        return json({ releases: sorted, codeHosts: options.codeHosts ?? {} })
      },
    ],
    [
      'GET',
      /^\/observe\/releases\/([^/]+)$/,
      async (request, [release], url) => {
        const env = queryEnvironment(url)
        const { config } = await observeConfig(request, env, 'viewer')
        const { releases } = await config.load(env)
        const name = decodeURIComponent(release!)
        return json({
          release: name,
          services: releases
            .filter(r => r.release === name)
            .sort((a, b) => (a.service < b.service ? -1 : 1)),
          codeHosts: options.codeHosts ?? {},
        })
      },
    ],
    [
      'PUT',
      /^\/observe\/releases\/([^/]+)$/,
      async (request, [release]) => {
        const body = await readBody(request)
        const env = typeof body.environment === 'string' ? body.environment : ''
        if (!env) throw invalid('"environment" is required')
        const { config, user } = await observeConfig(request, env, 'editor')
        const reason = readReason(body.reason)
        const problem = releaseCodeProblem(body)
        if (problem) throw invalid(problem)
        const record = releaseCodeRecord(decodeURIComponent(release!), body)
        await config.write(
          env,
          { kind: 'release', release: record },
          auditInput(request, user, reason),
        )
        return json(record)
      },
    ],
    [
      'GET',
      /^\/observe\/alerts$/,
      async (request, _params, url) => {
        const env = queryEnvironment(url)
        const { config, user } = await observeConfig(request, env, 'viewer')
        const { alerts } = await config.load(env)
        // Only an admin sees the targets and the webhook secrets.
        const admin = (await options.roleFor(user, env)) === 'admin'
        return json({
          ...alerts,
          channels: admin ? alerts.channels : alerts.channels.map(c => publicChannel(c)!),
          email: Boolean(options.sendEmail),
        })
      },
    ],
    [
      'PUT',
      /^\/observe\/alerts\/rules\/([^/]+)$/,
      async (request, [id]) => {
        const body = await readBody(request)
        const env = typeof body.environment === 'string' ? body.environment : ''
        if (!env) throw invalid('"environment" is required')
        const { config, user } = await observeConfig(request, env, 'editor')
        const reason = readReason(body.reason)
        const { alerts } = await config.load(env)
        const problem = ruleProblem(
          body.rule,
          id!,
          alerts.channels.map(c => c.id),
        )
        if (problem) throw invalid(problem)
        const rule = { ...(body.rule as AlertRule), id: id! }
        await config.write(env, { kind: 'alertRule', rule }, auditInput(request, user, reason))
        return json(rule)
      },
    ],
    [
      'PUT',
      /^\/observe\/alerts\/channels\/([^/]+)$/,
      async (request, [id]) => {
        const body = await readBody(request)
        const env = typeof body.environment === 'string' ? body.environment : ''
        if (!env) throw invalid('"environment" is required')
        const { config, user } = await observeConfig(request, env, 'admin')
        const reason = readReason(body.reason)
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id!)) {
          throw invalid('The id must be 1 to 64 lowercase letters, digits, _ and -')
        }
        const problem = channelProblem(body.channel, Boolean(options.sendEmail))
        if (problem) throw invalid(problem)
        const input = body.channel as AlertChannel
        const old = (await config.load(env)).alerts.channels.find(c => c.id === id)
        const channel: AlertChannel = {
          id: id!,
          name: input.name,
          kind: input.kind,
          target: input.target,
          // A webhook keeps its key, so the receiver does not need a new one.
          ...(input.kind === 'webhook' ? { secret: old?.secret ?? newWebhookSecret() } : {}),
        }
        await config.write(
          env,
          { kind: 'alertChannel', channel },
          auditInput(request, user, reason),
        )
        return json(channel)
      },
    ],
    [
      'POST',
      /^\/observe\/alerts\/test$/,
      async request => {
        const body = await readBody(request)
        const env = typeof body.environment === 'string' ? body.environment : ''
        if (!env) throw invalid('"environment" is required')
        await observeConfig(request, env, 'admin')
        const problem = channelProblem(body.channel, Boolean(options.sendEmail))
        if (problem) throw invalid(problem)
        const input = body.channel as AlertChannel
        const id = typeof input.id === 'string' ? input.id : ''
        const saved = id
          ? (await options.observeConfig!.load(env)).alerts.channels.find(c => c.id === id)
          : undefined
        try {
          await deliver(
            { ...input, ...(saved?.secret ? { secret: saved.secret } : {}) },
            { id: 'test', name: 'Test' },
            env,
            [{ signal: 'test', message: 'This is a test alert from the Benchdog dashboard.' }],
            delivery,
          )
        } catch (e) {
          throw invalid(`The test alert failed: ${(e as Error).message}`)
        }
        return new Response(null, { status: 204 })
      },
    ],
    [
      'POST',
      /^\/observe\/alerts\/check$/,
      async (_request, _params, url) => {
        const secret = options.cronSecret
        if (!secret || _request.headers.get('authorization') !== `Bearer ${secret}`) {
          throw new Problem(401, 'UNAUTHENTICATED', 'The cron secret is wrong or not set')
        }
        const { observe, observeConfig: config } = options
        if (!observe || !config) throw new Problem(404, 'NOT_FOUND', 'Observe is not configured')
        const to = new Date(url.searchParams.get('to') ?? Date.now())
        if (Number.isNaN(+to)) throw invalid('"to" must be an ISO 8601 time')
        const fired: { environment: string; rule: string; signals: string[]; failed: string[] }[] =
          []
        for (const { name: env } of environments) {
          const current = await config.load(env)
          for (const rule of current.alerts.rules) {
            if (!rule.enabled) continue
            const lines = await alertLines(observe, env, current, rule, to)
            const { fired: news, active } = alertTransition(
              current.alerts.active[rule.id] ?? [],
              lines.map(l => l.signal),
            )
            const before = current.alerts.active[rule.id] ?? []
            if (news.length === 0 && active.join() === before.join()) continue
            const failed: string[] = []
            if (news.length) {
              const sent = lines.filter(l => news.includes(l.signal))
              for (const channelId of rule.channels) {
                const channel = current.alerts.channels.find(c => c.id === channelId)
                if (!channel) continue
                try {
                  await deliver(channel, rule, env, sent, delivery)
                } catch (e) {
                  failed.push(`${channel.id}: ${(e as Error).message}`)
                }
              }
            }
            await config.write(
              env,
              { kind: 'alertState', rule: rule.id, active, fired: news },
              {
                actor: { id: ALERTS_ACTOR },
                source: 'worker',
                reason: news.length
                  ? `The alert "${rule.name}" fired: ${news.join(', ')}`
                  : `The alert "${rule.name}" stopped firing`,
              },
            )
            if (news.length) fired.push({ environment: env, rule: rule.id, signals: news, failed })
          }
        }
        return json({ fired })
      },
    ],
    [
      'GET',
      /^\/observe\/events\/rejects$/,
      async (request, _params, url) => {
        const { observe, env } = await observeQuery(request, url)
        return json({ rejects: await observe.rejectCounts(env, readRange(url)) })
      },
    ],
    [
      'GET',
      /^\/observe\/config$/,
      async (request, _params, url) => {
        const env = queryEnvironment(url)
        const { config } = await observeConfig(request, env, 'viewer')
        return json(viewerConfig(await config.load(env)))
      },
    ],
    [
      'GET',
      /^\/observe\/config\/audit$/,
      async (request, _params, url) => {
        const env = queryEnvironment(url)
        const { config, user } = await observeConfig(request, env, 'viewer')
        const entries = await config.auditLog(env)
        // The console API data PRD, FR-8 (WI-7): the entries of the data requests hold the id of
        // a person, so they are for the admin role only (NFR-3).
        const admin = await need(user, env, 'admin', 'observe.admin').then(
          () => true,
          (error: unknown) => {
            if (error instanceof Problem && error.status === 403) return false
            throw error
          },
        )
        return json({
          entries: admin ? entries : entries.filter(e => !e.action.startsWith('observe.subject.')),
        })
      },
    ],
    [
      'PUT',
      /^\/observe\/rules$/,
      async request => {
        const body = await readBody(request)
        const env = typeof body.environment === 'string' ? body.environment : ''
        if (!env) throw invalid('"environment" is required')
        const { config, user } = await observeConfig(request, env, 'admin')
        const reason = readReason(body.reason)
        const rules = readRules(body.rules)
        await config.write(env, { kind: 'rules', rules }, auditInput(request, user, reason))
        await feed.publish(env)
        return json(viewerConfig(await config.load(env)))
      },
    ],
    [
      'PUT',
      /^\/observe\/events-schema$/,
      async request => {
        const body = await readBody(request)
        const env = typeof body.environment === 'string' ? body.environment : ''
        if (!env) throw invalid('"environment" is required')
        const { config, user } = await observeConfig(request, env, 'admin')
        const reason = readReason(body.reason)
        if (!validateEventsFile(body.events)) {
          const first = validateEventsFile.errors?.[0]
          throw invalid(
            `The events file is not valid: ${first?.instancePath || '/'} ${first?.message ?? ''}`.trim(),
          )
        }
        const events = body.events as EventsFile
        await config.write(env, { kind: 'events', events }, auditInput(request, user, reason))
        return json(viewerConfig(await config.load(env)))
      },
    ],
    [
      'GET',
      /^\/observe\/events$/,
      async (request, _params, url) => {
        const { observe, env } = await observeQuery(request, url)
        // With users=true, the distinct count needs a range of 7 days or less (NFR-2, FR-3).
        const users = url.searchParams.get('users') === 'true'
        const range = users ? readAggregateRange(url) : readRange(url)
        const interval = url.searchParams.get('interval') ?? 'day'
        if (interval !== 'hour' && interval !== 'day')
          throw invalid('"interval" must be hour or day')
        const name = url.searchParams.get('name')
        const counts = await observe.eventCounts(env, {
          ...range,
          interval,
          ...(name ? { name } : {}),
        })
        if (!users) return json({ counts })
        // The console API data PRD, FR-3 (WI-2): `null` for a name with no identity.
        const byName: Record<string, number | null> = {}
        for (const u of await observe.eventUsers(env, range)) byName[u.name] = u.users
        return json({ counts, users: byName })
      },
    ],
    // The console API data PRD, FR-1 and FR-2 (WI-1): the exposures of each flag by hour.
    [
      'GET',
      /^\/observe\/exposures$/,
      async (request, _params, url) => {
        const { observe, env } = await observeQuery(request, url)
        const range = readAggregateRange(url)
        const rows = await observe.exposureCounts(env, range)
        const flag = url.searchParams.get('flag')
        const flags: Record<string, { total: number; hours: HourCount[] }> = {}
        for (const { flag: key, bucket, count } of rows) {
          if (flag !== null && key !== flag) continue
          const entry = (flags[key] ??= { total: 0, hours: [] })
          entry.total += count
          entry.hours.push({ bucket, count })
        }
        // `any` is for the environment, not the flag: with no exposure at all, the page shows —.
        return json({ any: rows.length > 0, flags })
      },
    ],
    [
      'GET',
      /^\/observe\/traces$/,
      async (request, _params, url) => {
        const { observe, env } = await observeQuery(request, url)
        const range = readRange(url)
        const q = url.searchParams
        const limit = Number(q.get('limit') ?? 50)
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
          throw invalid('"limit" must be a whole number from 1 to 200')
        }
        const durationMs = (key: string) => {
          const raw = q.get(key)
          if (raw === null) return undefined
          const ms = Number(raw)
          if (raw.trim() === '' || !Number.isFinite(ms) || ms < 0) {
            throw invalid(`"${key}" must be a number of 0 or more`)
          }
          return ms
        }
        const minMs = durationMs('minDurationMs')
        const maxMs = durationMs('maxDurationMs')
        if (minMs !== undefined && maxMs !== undefined && minMs > maxMs) {
          throw invalid('"minDurationMs" must not be more than "maxDurationMs"')
        }
        const release = q.get('release')
        if (release !== null && (release.length < 1 || release.length > 200)) {
          throw invalid('"release" must have 1 to 200 characters')
        }
        const query = {
          ...range,
          ...(q.get('service') ? { service: q.get('service')! } : {}),
          ...(q.get('name') ? { name: q.get('name')! } : {}),
          ...(q.get('errors') === 'true' ? { errors: true } : {}),
          ...(minMs === undefined ? {} : { minDurationNs: Math.round(minMs * 1e6) }),
          ...(maxMs === undefined ? {} : { maxDurationNs: Math.round(maxMs * 1e6) }),
          ...(release === null ? {} : { release }),
        }
        // The facets count every trace of the search: the limit is only for the list.
        const [traces, facets] = await Promise.all([
          observe.searchTraces(env, { ...query, limit }),
          observe.traceFacets(env, { ...query, limit: 200 }),
        ])
        return json({ traces, facets })
      },
    ],
    [
      'GET',
      /^\/observe\/replays$/,
      async (request, _params, url) => {
        const { observe, env } = await observeQuery(request, url)
        const query = readReplayQuery(url)
        const list = await observe.replays(env, query)
        return json({
          replays: list.replays,
          total: list.total,
          matched: list.replays.length,
          sessions: list.sessions,
        })
      },
    ],
    [
      'GET',
      /^\/observe\/replays\/([^/]+)$/,
      async (request, [replayId], url) => {
        const { observe, env } = await observeQuery(request, url)
        const chunks = await observe.replayChunks(env, replayId!)
        if (chunks.length === 0) {
          throw new Problem(404, 'NOT_FOUND', `No replay "${replayId}" in ${env}`)
        }
        const meta = await observe.replayMeta(env, replayId!)
        // The seq numbers from 0 to the last chunk that have no chunk: a gap in the data.
        const seqs = new Set(chunks.map(c => c.seq))
        const last = Math.max(...seqs)
        const missing = Array.from({ length: last + 1 }, (_, i) => i).filter(i => !seqs.has(i))
        // A chunk that is not a JSON array adds no events. The page loads at most 20 MB.
        let bytes = 0
        let truncated = false
        const events: unknown[] = []
        // The time span of each run of missing chunks: from the last event before it to the first
        // event after it (ms since the epoch), so the timeline can shade it.
        const gaps: { from: number; to: number }[] = []
        let previous: { seq: number; time: number } | null = null
        for (const chunk of chunks) {
          bytes += chunk.events.length
          if (bytes > MAX_REPLAY_BYTES) {
            truncated = true
            break
          }
          let list: unknown[] = []
          try {
            const parsed: unknown = JSON.parse(chunk.events)
            if (Array.isArray(parsed)) list = parsed as unknown[]
          } catch {
            // Not JSON: no events.
          }
          events.push(...list)
          const times = list
            .map(e => (e as { timestamp?: unknown }).timestamp)
            .filter((t): t is number => typeof t === 'number')
          const first = times.length ? Math.min(...times) : Date.parse(chunk.timestamp)
          if (previous && chunk.seq > previous.seq + 1)
            gaps.push({ from: previous.time, to: first })
          previous = { seq: chunk.seq, time: times.length ? Math.max(...times) : first }
        }
        return json({ replayId, chunks: chunks.length, meta, missing, gaps, truncated, events })
      },
    ],
    [
      'GET',
      /^\/observe\/replays\/([^/]+)\/traces$/,
      async (request, [replayId], url) => {
        const { observe, env } = await observeQuery(request, url)
        const [replay] = (
          await observe.replays(env, {
            from: new Date(0).toISOString(),
            to: FAR_FUTURE,
            q: replayId!,
          })
        ).replays.filter(r => r.replayId === replayId)
        if (!replay) throw new Problem(404, 'NOT_FOUND', `No replay "${replayId}" in ${env}`)
        // The traces of the replay that the sampler and the retention kept (FR-16).
        const traces = await observe.replayTraces(env, {
          replayId: replayId!,
          from: new Date(Date.parse(replay.start) - 60_000).toISOString(),
          to: new Date(Date.parse(replay.end) + 60_000).toISOString(),
        })
        return json({ traces })
      },
    ],
    [
      'GET',
      /^\/observe\/replays\/([^/]+)\/errors$/,
      async (request, [replayId], url) => {
        const { observe, env } = await observeQuery(request, url)
        const [replay] = (
          await observe.replays(env, {
            from: new Date(0).toISOString(),
            to: FAR_FUTURE,
            q: replayId!,
          })
        ).replays.filter(r => r.replayId === replayId)
        if (!replay) throw new Problem(404, 'NOT_FOUND', `No replay "${replayId}" in ${env}`)
        // The time of the replay, 1 minute on each side (NFR-5 of the replay PRD).
        const from = new Date(Date.parse(replay.start) - 60_000).toISOString()
        const to = new Date(Date.parse(replay.end) + 60_000).toISOString()
        const records = await observe.replayErrors(env, { replayId: replayId!, from, to })
        const issues = records.length
          ? await observe.issues(env, {
              from: new Date(Date.parse(replay.start) - ISSUE_DAYS * 86_400_000).toISOString(),
              to: new Date(Math.max(Date.now(), Date.parse(to))).toISOString(),
            })
          : []
        const errors = await Promise.all(
          records.map(async record => {
            const a = record.attributes
            const release = record.resource['service.version'] ?? ''
            const stack = a['exception.stacktrace'] ?? ''
            const maps =
              release && options.sourceMaps ? await options.sourceMaps.sourceMaps(env, release) : []
            const fingerprint = a[FINGERPRINT_ATTRIBUTE] ?? ''
            return {
              // The store gives nanoseconds. The replay page uses ms.
              time: new Date(
                Date.parse(record.timestamp.replace(/(\.\d{3})\d*Z$/, '$1Z')),
              ).toISOString(),
              fingerprint,
              traceId: record.traceId,
              spanId: record.spanId,
              type: a['exception.type'] ?? '',
              message: a['exception.message'] ?? '',
              release,
              issueEvents: issues.find(i => i.fingerprint === fingerprint)?.count ?? 0,
              frames: stackFrames(maps.length ? applySourceMaps(stack, maps) : stack),
              code: maps.length ? codeContext(stack, maps) : null,
            }
          }),
        )
        return json({ errors })
      },
    ],
    [
      'GET',
      /^\/observe\/ai$/,
      async (request, _params, url) => {
        const { observe, env } = await observeQuery(request, url)
        return json({ models: await observe.aiUsage(env, readRange(url)) })
      },
    ],
    [
      'GET',
      /^\/observe\/traces\/([^/]+)$/,
      async (request, [traceId], url) => {
        const { observe, env } = await observeQuery(request, url)
        if (!/^[0-9a-f]{32}$/.test(traceId!))
          throw invalid('A trace ID is 32 lowercase hex characters')
        const all = await observe.trace(env, traceId!)
        if (all.length === 0) throw new Problem(404, 'NOT_FOUND', `No trace "${traceId}" in ${env}`)
        // The first spans by start time (NFR-1 of the code links PRD).
        // shortcut: the store reads all spans of the trace, and the route drops the rest. Upgrade
        // with a limit on `ObserveStore.trace` when traces of 100,000 spans are common.
        const truncated = all.length > MAX_TRACE_SPANS
        const stored = await releaseCodes(env)
        const maps = sourceMapsOf(env)
        const releases: Record<string, ReleaseCodeInfo> = {}
        const spans = await Promise.all(
          all.slice(0, MAX_TRACE_SPANS).map(async span => {
            const release = span.resource['service.version'] ?? ''
            const key = `${span.serviceName}@${release}`
            if (release && !(key in releases)) {
              const info = codeOfRelease(stored, span.serviceName, span.resource)
              if (info) releases[key] = info
            }
            // Only a code origin in a minified file (a URL) reads the source maps.
            const file = codeOrigin(span.attributes)?.file ?? ''
            if (!/^https?:\/\//i.test(file)) return span
            return mapSpanOrigin(span, mapperOf(await maps(release)))
          }),
        )
        return json({ spans, releases, codeHosts: options.codeHosts ?? {}, truncated })
      },
    ],
    [
      'GET',
      /^\/observe\/code$/,
      async (request, _params, url) => {
        const { observe, env } = await observeQuery(request, url)
        const read = readCodeQuery(url, readRange)
        if ('problem' in read) throw invalid(read.problem)
        const { query, line } = read
        if (query.file === undefined) return json({ files: await observe.codeFiles(env, query) })
        const lines = await observe.codeLines(env, { ...query, file: query.file })
        // The service of the most lines, then the first by name.
        const count = new Map<string, number>()
        for (const l of lines) count.set(l.service, (count.get(l.service) ?? 0) + 1)
        const [service = ''] = [...count.entries()]
          .sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1))
          .map(([name]) => name)
        return json({
          file: query.file,
          service,
          lines: line === undefined ? lines : lines.filter(l => l.line === line),
        })
      },
    ],
    [
      'GET',
      /^\/observe\/logs$/,
      async (request, _params, url) => {
        const { observe, env } = await observeQuery(request, url)
        const range = readRange(url)
        const q = url.searchParams
        const limit = Number(q.get('limit') ?? 100)
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
          throw invalid('"limit" must be a whole number from 1 to 500')
        }
        const codeLine = q.has('codeLine') ? Number(q.get('codeLine')) : undefined
        if (
          codeLine !== undefined &&
          (!/^\d+$/.test(q.get('codeLine') ?? '') ||
            !Number.isSafeInteger(codeLine) ||
            codeLine < 1)
        ) {
          throw invalid('"codeLine" must be a whole number of 1 or more')
        }
        return json({
          logs: await observe.logs(env, {
            ...range,
            limit,
            ...(q.get('q') ? { q: q.get('q')! } : {}),
            ...(q.get('traceId') ? { traceId: q.get('traceId')! } : {}),
            ...(q.get('spanId') ? { spanId: q.get('spanId')! } : {}),
            ...(q.get('codeFile') ? { codeFile: q.get('codeFile')! } : {}),
            ...(codeLine === undefined ? {} : { codeLine }),
          }),
        })
      },
    ],
    [
      'POST',
      /^\/metrics$/,
      async request => {
        const user = await signedIn(request)
        const metrics = metricStore()
        const body = await readBody(request)
        const env = environment(String(body.environment ?? ''))
        await need(user, env, 'viewer', 'flag.read')
        const read = readSamples(body.samples, await store.load(env), new Date().toISOString())
        if ('problem' in read) throw invalid(read.problem)
        await metrics.record(env, read.samples)
        return new Response(null, { status: 204 })
      },
    ],
    [
      'GET',
      /^\/environments\/([^/]+)\/guards$/,
      async (request, [name]) => {
        const user = await signedIn(request)
        const metrics = metricStore()
        const env = environment(name!)
        await need(user, env, 'viewer', 'flag.read')
        const [guards, log] = await Promise.all([metrics.guards(env), store.auditLog(env)])
        const now = Date.now()
        const withHealth = await Promise.all(
          guards.map(async g => ({ ...g, health: await guardHealth(metrics, env, g, log, now) })),
        )
        return json({ guards: withHealth.sort((a, b) => (a.id < b.id ? -1 : 1)) })
      },
    ],
    [
      'PUT',
      /^\/environments\/([^/]+)\/guards\/([^/]+)$/,
      async (request, [name, id]) => {
        const user = await signedIn(request)
        const metrics = metricStore()
        const env = environment(name!)
        await need(user, env, 'editor', 'flag.write')
        const body = await readBody(request)
        const problem = guardProblem(body, id!, await store.load(env))
        if (problem) throw invalid(problem)
        const guard = storedGuard(body as unknown as Guard)
        await metrics.putGuard(env, guard)
        return json(guard)
      },
    ],
    [
      'DELETE',
      /^\/environments\/([^/]+)\/guards\/([^/]+)$/,
      async (request, [name, id]) => {
        const user = await signedIn(request)
        const metrics = metricStore()
        const env = environment(name!)
        await need(user, env, 'editor', 'flag.write')
        if (!(await metrics.deleteGuard(env, id!)))
          throw new Problem(404, 'NOT_FOUND', `No guard "${id}"`)
        return new Response(null, { status: 204 })
      },
    ],
    [
      'POST',
      /^\/cron\/rollouts$/,
      async (request, _params, url) => {
        cronOnly(request)
        const to = Date.parse(url.searchParams.get('to') ?? '') || Date.now()
        const halted: { environment: string; flag: string; guard: string; variation: string }[] = []
        const completed: { environment: string; flag: string }[] = []
        const audit = (action: AuditAction, reason: string): AuditInput => ({
          actor: { id: GUARDS_ACTOR },
          source: 'worker',
          action,
          reason,
        })
        for (const { name: env } of environments) {
          let log = await store.auditLog(env)
          // A halt never waits for an approval, as the kill switch: it lowers the exposure.
          for (const g of options.metrics ? await options.metrics.guards(env) : []) {
            const flag = (await store.load(env)).flags[g.flag]
            if (!flag || exposure(flag) === 0) continue
            const health = await guardHealth(options.metrics!, env, g, log, to)
            const bad = health.variations.find(v => v.breach)
            if (!bad) continue
            const next =
              (g.action === 'rollback' ? rollbackFlag(log, g.flag) : null) ??
              haltedFlag(flag, g.control)
            const reason =
              `The guard "${g.id}" saw ${g.metric} ${bad.mean} for "${bad.variation}", ` +
              `against ${health.control.mean} for "${g.control}"`
            await write(env, { kind: 'putFlag', flag: next }, audit('rollout.halted', reason))
            halted.push({ environment: env, flag: g.flag, guard: g.id, variation: bad.variation })
            log = await store.auditLog(env)
          }
          const set = await store.load(env)
          for (const flag of Object.values(set.flags)) {
            if (!rolloutComplete(log, flag.key, to)) continue
            await write(
              env,
              { kind: 'putFlag', flag },
              audit('rollout.completed', 'The flag held at 100% for 24 hours with no halt'),
            )
            completed.push({ environment: env, flag: flag.key })
          }
        }
        return json({ halted, completed })
      },
    ],
    [
      'GET',
      /^\/stream$/,
      async (_request, _params, url) =>
        stream(environment(url.searchParams.get('env') ?? environments[0]!.name)),
    ],
  ]

  return async request => {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(basePath))
      return problem(new Problem(404, 'NOT_FOUND', 'Not found'))
    const path = url.pathname.slice(basePath.length) || '/'
    if (options.authz && (path === '/authz' || path.startsWith('/authz/'))) {
      return options.authz.handle(
        request,
        path.slice('/authz'.length) || '/',
        url,
        authzContext(await options.authenticate(request)),
      )
    }
    try {
      for (const [method, pattern, handler] of routes) {
        const match = pattern.exec(path)
        if (match && method === request.method) {
          return await handler(request, match.slice(1).map(decodeURIComponent), url)
        }
      }
      throw new Problem(404, 'NOT_FOUND', `No route for ${request.method} ${path}`)
    } catch (e) {
      if (e instanceof Problem) return problem(e)
      throw e
    }
  }
}
