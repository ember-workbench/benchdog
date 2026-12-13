import Service from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import type {
  Approval,
  AuditEntry,
  ChainResult,
  Expression,
  Flag,
  FlagSet,
  FlagUsage,
  Guard,
  GuardHealth,
  EventCount,
  HourCount,
  EventsFile,
  ObserveAuditEntry,
  ObserveConfig,
  ObserveRules,
  RejectCount,
  SubjectExport,
  Experiment,
  BrowserCount,
  IssueGroup,
  IssueState,
  IssueStatus,
  LogRecord,
  SourceMapRelease,
  CodeFile,
  CodeHostKind,
  CodeLine,
  PathMap,
  ReleaseCodeRecord,
  SpanRecord,
  AiModelUsage,
  AlertChannel,
  AlertRule,
  AlertsConfig,
  ReplayMeta,
  ReplaySummary,
  TraceFacets,
  TraceSummary,
} from '@benchdog-ts/core'
import type { IssueEvent, References } from '@benchdog-ts/admin-api'
import type { MigrationActionInput, MigrationDetail, MigrationSummary } from '@benchdog-ts/migrate'
import type { LogSearchFields, ReleaseCode } from '../code-links.ts'
import type { TraceListQuery } from '../observe.ts'

export type Role = 'viewer' | 'editor' | 'approver' | 'admin'

export interface Environment {
  name: string
  protected: boolean
  promotesTo: string | null
}

export interface Me {
  user: { id: string; name?: string }
  roles: Record<string, Role>
}

/** A group that a flag can name. `registered` says that the app has it in code. */
export interface AudienceGroup {
  key: string
  description?: string
  registered: boolean
  flags: string[]
}

export interface AudienceActorType {
  type: string
  label?: string
  lookup: boolean
}

export interface Audience {
  groups: AudienceGroup[]
  actorTypes: AudienceActorType[]
  actorLookup: boolean
}

/** An actor that the lookup of the host found. */
export interface ActorMatch {
  id: string
  name?: string
  note?: string
}

/** A guard of a rollout with its state now (`GET /environments/:env/guards`). */
export type GuardWithHealth = Guard & { health: GuardHealth }

/** One comparison of a treatment with the control (`GET /observe/experiments/:key/results`). */
export interface ResultComparison {
  variant: string
  control: { n: number; mean: number }
  treatment: { n: number; mean: number }
  ready: boolean
  effect: number
  interval: [number, number]
  p: number
  significant: boolean
  harmful: boolean
}

/** The results of an experiment. */
export interface ExperimentResults {
  key: string
  status: string
  from: string
  to: string
  arms: Record<string, number>
  srm: { p: number; mismatch: boolean }
  metrics: { id: string; role: 'primary' | 'guardrail'; comparisons: ResultComparison[] }[]
}

/**
 * `GET /observe/exposures`: the exposures of each flag with one in the range. `any` is false when
 * the environment has no exposure at all.
 */
export interface Exposures {
  any: boolean
  flags: Record<string, { total: number; hours: HourCount[] }>
}

/** An issue, as `GET /observe/issues` gives it: the group, its state and its status. */
export interface Issue extends IssueGroup {
  state: IssueState | 'regressed'
  status: IssueStatus | null
  /**
   * With `hours=24` (WI-4 of the console API data PRD): the error records of the 24 hours, oldest
   * first, or `null` when the host did not count them.
   */
  hours?: HourCount[] | null
  /**
   * On the issue page (WI-5 of the console API data PRD): the error records of each browser, the
   * most first. An older host does not give it.
   */
  browsers?: BrowserCount[]
}

/** An error event of an issue, with the spans and the logs of its trace. */
export interface IssueEventDetail extends IssueEvent {
  spans: SpanRecord[]
  logs: LogRecord[]
}

/** `GET /observe/alerts`: the rules, the channels, the signals that fire, and email support. */
export interface AlertsView extends AlertsConfig {
  email: boolean
}

/** A role of the host app (SPEC 11.2). */
export interface AuthzRole {
  permissions: string[]
  description?: string
}

export interface AuthzRoles {
  code: Record<string, AuthzRole>
  store: Record<string, AuthzRole>
  roles: Record<string, AuthzRole>
}

/** A grant (SPEC 11.4). */
export interface AuthzGrant {
  subject: string
  role: string
  effect?: 'allow' | 'deny'
  tenant?: string
  resource?: { kind: string; id: string }
}

/** A decision with its explain trace (SPEC 11.5, 11.6). */
export interface AuthzDecision {
  allow: boolean
  reason: string
  policy?: string
  trace?: { step: string; name: string; matched: boolean }[]
}

/** An error from the API (RFC 9457 problem). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/** The phase machine of Benchdog Migrate refused an action (`409`, code `REFUSED`). */
export class MigrationRefused extends ApiError {
  constructor(
    message: string,
    /** The code of the phase machine, for example `gate_failed`. */
    readonly refusal: string,
    /** The closed gates of a `gate_failed`. */
    readonly missing: string[],
  ) {
    super(409, 'REFUSED', message)
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

const DEMO = 'demo:memory'
const meta = () =>
  document.querySelector<HTMLMetaElement>('meta[name="benchdog-api"]')?.content ?? ''

/** The API path: the `benchdog-api` meta tag, else `api/` next to the page. */
const defaultBase = (): string => {
  const path = meta() === DEMO ? '' : meta()
  return new URL(path || 'api/', document.baseURI.replace(/#.*$/, '')).href.replace(/\/$/, '')
}

/** The Benchdog admin API (`spec/openapi.yaml`). Every write records the dashboard as its source. */
/** One error of a replay, with the source maps of its release (FR-9). */
export interface ReplayError {
  time: string
  fingerprint: string
  traceId: string
  spanId: string
  type: string
  message: string
  release: string
  /** The error records of its issue in the log retention. */
  issueEvents: number
  frames: { function: string; file: string; line: number; column: number }[]
  /** 5 lines of code around the top frame, or `null` with no source map with `sourcesContent`. */
  code: { file: string; start: number; hit: number; lines: string[] } | null
}

/** `GET /observe/replays`: the replays that match, and the counts of the range. */
export interface ReplayListData {
  replays: ReplaySummary[]
  /** The replays in the range, before the filters. */
  total: number
  matched: number
  /** The sessions in the range, before the filters. */
  sessions: number
}

/** `GET /observe/replays/:id`: the events of a replay and its metadata. */
export interface ReplayData {
  replayId: string
  chunks: number
  meta: ReplayMeta | null
  /** The `seq` numbers with no chunk. */
  missing: number[]
  /** The time spans (ms since the epoch) with no data. */
  gaps: { from: number; to: number }[]
  /** The events pass 20 MB, so the page has only the first 20 MB. */
  truncated: boolean
  events: unknown[]
}

export default class ApiService extends Service {
  base = defaultBase()
  fetch: Fetch = (url, init) => globalThis.fetch(url, init)

  /** Is this page the live demo (`<meta name="benchdog-api" content="demo:memory">`)? */
  get demoRequested(): boolean {
    return meta() === DEMO
  }

  #demo: Promise<void> | undefined

  /**
   * Runs the real admin API on a store in memory in this page, with seeded flags. It starts one
   * time only: the application route calls it again on each refresh, and the changes must stay.
   */
  startDemo(): Promise<void> {
    this.#demo ??= (async () => {
      const base = 'http://benchdog.demo/api'
      const { demoFetch } = await import('../demo.ts')
      this.use(await demoFetch(base), base)
    })()
    return this.#demo
  }

  /** For tests and the guide's live demo: send requests to another handler. */
  use(fetch: Fetch, base = 'http://benchdog.test/api') {
    this.fetch = fetch
    this.base = base
  }

  /** Each request is a test waiter, so tests wait for it to finish. */
  #call<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ data: T; etag: string | null; status: number }> {
    return waitForPromise(this.#send<T>(method, path, body, headers))
  }

  async #send<T>(
    method: string,
    path: string,
    body: unknown,
    headers: Record<string, string>,
  ): Promise<{ data: T; etag: string | null; status: number }> {
    const response = await this.fetch(`${this.base}${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        'x-benchdog-source': 'dashboard',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const type = response.headers.get('content-type') ?? ''
    const data = type.includes('json') ? await response.json() : undefined
    if (!response.ok) {
      const problem = (data ?? {}) as {
        code?: string
        title?: string
        refusal?: unknown
        missing?: unknown
      }
      const title = problem.title ?? `Request failed (${response.status})`
      if (response.status === 409 && typeof problem.refusal === 'string')
        throw new MigrationRefused(
          title,
          problem.refusal,
          Array.isArray(problem.missing) ? problem.missing.map(String) : [],
        )
      throw new ApiError(response.status, problem.code ?? 'ERROR', title)
    }
    return { data: data as T, etag: response.headers.get('etag'), status: response.status }
  }

  async me() {
    return (await this.#call<Me>('GET', '/me')).data
  }

  // Authz (the Access pages, A8). A host with no Authz gives 404 on these routes.

  /** The dashboard permissions of the user in each environment, or null with no Authz. */
  async authzMe(): Promise<Record<string, string[]> | null> {
    try {
      return (await this.#call<{ permissions: Record<string, string[]> }>('GET', '/authz/me')).data
        .permissions
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null
      throw e
    }
  }
  async authzRoles() {
    return (await this.#call<AuthzRoles>('GET', '/authz/roles')).data
  }
  async putAuthzRole(name: string, role: AuthzRole, reason: string) {
    return (
      await this.#call<unknown>('PUT', `/authz/roles/${encodeURIComponent(name)}`, {
        ...role,
        reason,
      })
    ).status
  }
  async deleteAuthzRole(name: string, reason: string) {
    return (
      await this.#call<unknown>('DELETE', `/authz/roles/${encodeURIComponent(name)}`, { reason })
    ).status
  }
  async authzGrants(subject?: string) {
    const q = subject ? `?subject=${encodeURIComponent(subject)}` : ''
    return (await this.#call<{ grants: AuthzGrant[] }>('GET', `/authz/grants${q}`)).data.grants
  }
  async addGrant(grant: AuthzGrant, reason: string) {
    return (await this.#call<unknown>('POST', '/authz/grants', { grant, reason })).status
  }
  async revokeGrant(grant: AuthzGrant, reason: string) {
    return (await this.#call<unknown>('POST', '/authz/grants/revoke', { grant, reason })).status
  }
  async authzUsers() {
    return (await this.#call<{ users: { id: string; name?: string }[] }>('GET', '/authz/users'))
      .data.users
  }
  async effective(subject: string, tenant?: string) {
    const q = tenant ? `?tenant=${encodeURIComponent(tenant)}` : ''
    return (
      await this.#call<{ roles: string[]; permissions: string[] }>(
        'GET',
        `/authz/subjects/${encodeURIComponent(subject)}/effective${q}`,
      )
    ).data
  }
  async explain(input: {
    subject: string
    action: string
    resource: { kind: string; id?: string; tenant?: string; attributes: Record<string, unknown> }
    context: Record<string, unknown>
  }) {
    return (await this.#call<AuthzDecision>('POST', '/authz/explain', input)).data
  }
  async environments() {
    return (await this.#call<{ environments: Environment[] }>('GET', '/environments')).data
      .environments
  }
  async capabilities() {
    return (
      await this.#call<{
        backend: string
        capabilities: string[]
        audience?: boolean
        observe?: boolean
      }>('GET', '/capabilities')
    ).data
  }
  async audience(env: string) {
    return (await this.#call<Audience>('GET', `/audience?environment=${encodeURIComponent(env)}`))
      .data
  }
  /** Finds actors by text (`q`) or by exact ids (`ids`). A host with no lookup gives an empty list. */
  async actors(query: { q: string } | { ids: string[] }) {
    const q = new URLSearchParams('ids' in query ? { ids: query.ids.join(',') } : query)
    return (await this.#call<{ actors: ActorMatch[] }>('GET', `/actors?${q}`)).data.actors
  }
  /** Is the flag on for this actor? The API knows the actor id only. */
  async check(env: string, key: string, actor: string) {
    const q = new URLSearchParams({ environment: env, actor })
    return (
      await this.#call<{ enabled: boolean; reason: string }>(
        'GET',
        `/flags/${encodeURIComponent(key)}/check?${q}`,
      )
    ).data
  }
  async flagSet(env: string) {
    const { data, etag } = await this.#call<FlagSet>('GET', `/environments/${env}/flags`)
    return { set: data, etag }
  }
  async flag(env: string, key: string) {
    const { data, etag } = await this.#call<Flag>(
      'GET',
      `/environments/${env}/flags/${encodeURIComponent(key)}`,
    )
    return { flag: data, etag }
  }
  /** Saves a flag. In a protected environment, the result is an approval request. */
  async putFlag(env: string, flag: Flag, reason: string, etag?: string | null) {
    const {
      data,
      etag: next,
      status,
    } = await this.#call<Flag | Approval>(
      'PUT',
      `/environments/${env}/flags/${encodeURIComponent(flag.key)}`,
      { flag, reason },
      etag ? { 'if-match': etag } : {},
    )
    return status === 202
      ? { flag, etag: next, approval: data as Approval }
      : { flag: data as Flag, etag: next, approval: undefined }
  }
  async deleteFlag(env: string, key: string, reason: string) {
    await this.#call(
      'DELETE',
      `/environments/${env}/flags/${encodeURIComponent(key)}?reason=${encodeURIComponent(reason)}`,
    )
  }
  /** Saves a segment. In a protected environment, the result is an approval request. */
  async putSegment(env: string, name: string, expression: Expression, reason: string) {
    const { data, status } = await this.#call<Approval>(
      'PUT',
      `/environments/${env}/segments/${encodeURIComponent(name)}`,
      { expression, reason },
    )
    return { approval: status === 202 ? data : undefined }
  }
  async deleteSegment(env: string, name: string, reason: string) {
    const { data, status } = await this.#call<Approval>(
      'DELETE',
      `/environments/${env}/segments/${encodeURIComponent(name)}?reason=${encodeURIComponent(reason)}`,
    )
    return { approval: status === 202 ? data : undefined }
  }
  async kill(env: string, key: string, reason: string, allEnvironments = false) {
    return (
      await this.#call<Flag>('POST', `/environments/${env}/flags/${encodeURIComponent(key)}/kill`, {
        reason,
        allEnvironments,
      })
    ).data
  }
  async promote(env: string, key: string, to: string, reason: string) {
    return (
      await this.#call<Flag>(
        'POST',
        `/environments/${env}/flags/${encodeURIComponent(key)}/promote`,
        { to, reason },
      )
    ).data
  }
  async audit(env: string, query: { flag?: string; limit?: number; before?: number } = {}) {
    const q = new URLSearchParams(
      Object.entries(query)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, String(v)]),
    )
    return (
      await this.#call<{ entries: AuditEntry[]; next: number | null }>(
        'GET',
        `/environments/${env}/audit${q.size ? `?${q}` : ''}`,
      )
    ).data
  }
  /**
   * The approval requests of `state`: `pending` (the default), or the decided ones (`applied`,
   * `rejected` or `decided`), newest decision first.
   */
  async approvals(env: string, state = 'pending') {
    const q = state === 'pending' ? '' : `?state=${state}`
    return (
      await this.#call<{ approvals: Approval[] }>('GET', `/environments/${env}/approvals${q}`)
    ).data.approvals
  }
  async decide(env: string, id: string, decision: 'approve' | 'reject', reason: string) {
    return (
      await this.#call<Approval>('POST', `/environments/${env}/approvals/${id}/${decision}`, {
        reason,
      })
    ).data
  }
  async usage(env: string) {
    return (
      await this.#call<{ flags: Record<string, FlagUsage> }>('GET', `/environments/${env}/usage`)
    ).data.flags
  }
  /** The guards of the rollouts with their state, or `null` when the host keeps no metrics (`404`). */
  async guards(env: string): Promise<GuardWithHealth[] | null> {
    try {
      return (await this.#call<{ guards: GuardWithHealth[] }>('GET', `/environments/${env}/guards`))
        .data.guards
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null
      throw e
    }
  }
  /** The code references, or `null` when the host has none (`404`). */
  async references(): Promise<References | null> {
    try {
      return (await this.#call<References>('GET', '/references')).data
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null
      throw e
    }
  }
  async verify(env: string) {
    return (await this.#call<ChainResult>('GET', `/environments/${env}/audit/verify`)).data
  }

  // ---- Migrate ----

  /** The migrations, or `null` when the host has no Migrate runtime (`404`). */
  async migrations(): Promise<MigrationSummary[] | null> {
    try {
      return (await this.#call<{ migrations: MigrationSummary[] }>('GET', '/migrate/migrations'))
        .data.migrations
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null
      throw e
    }
  }
  async migration(id: string) {
    return (
      await this.#call<MigrationDetail>('GET', `/migrate/migrations/${encodeURIComponent(id)}`)
    ).data
  }
  /** Does an action. A refusal of the phase machine throws `MigrationRefused`. */
  async migrationAction(id: string, input: MigrationActionInput) {
    return (
      await this.#call<MigrationDetail>(
        'POST',
        `/migrate/migrations/${encodeURIComponent(id)}/actions`,
        input,
      )
    ).data
  }

  // ---- Observe ----

  async eventCounts(env: string, from: string, to: string, interval: 'hour' | 'day' = 'day') {
    const q = new URLSearchParams({ environment: env, from, to, interval })
    return (await this.#call<{ counts: EventCount[] }>('GET', `/observe/events?${q}`)).data.counts
  }
  /**
   * The counts of each event name by day, and the users of each name (`users=true`, WI-2 of the
   * console API data PRD). The range must be 7 days or less. `users` is `undefined` when the host
   * does not give it.
   */
  async eventCountsWithUsers(env: string, from: string, to: string) {
    const q = new URLSearchParams({ environment: env, from, to, interval: 'day', users: 'true' })
    return (
      await this.#call<{ counts: EventCount[]; users?: Record<string, number | null> }>(
        'GET',
        `/observe/events?${q}`,
      )
    ).data
  }
  /** The exposures of each flag by hour (`GET /observe/exposures`, WI-1 of the console API data PRD). */
  async exposures(env: string, from: string, to: string, flag?: string) {
    const q = new URLSearchParams({ environment: env, from, to, ...(flag ? { flag } : {}) })
    return (await this.#call<Exposures>('GET', `/observe/exposures?${q}`)).data
  }
  async rejectCounts(env: string, from: string, to: string) {
    const q = new URLSearchParams({ environment: env, from, to })
    return (await this.#call<{ rejects: RejectCount[] }>('GET', `/observe/events/rejects?${q}`))
      .data.rejects
  }
  /** The Observe config, or `null` when the host has no config store (`404`). */
  async observeConfig(env: string): Promise<ObserveConfig | null> {
    try {
      return (await this.#call<ObserveConfig>('GET', `/observe/config?environment=${env}`)).data
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null
      throw e
    }
  }
  async observeAudit(env: string) {
    return (
      await this.#call<{ entries: ObserveAuditEntry[] }>(
        'GET',
        `/observe/config/audit?environment=${env}`,
      )
    ).data.entries
  }
  async putObserveRules(env: string, rules: ObserveRules, reason: string) {
    return (
      await this.#call<ObserveConfig>('PUT', '/observe/rules', { environment: env, rules, reason })
    ).data
  }
  async experiments(env: string) {
    return (
      await this.#call<{ experiments: Experiment[] }>(
        'GET',
        `/observe/experiments?environment=${env}`,
      )
    ).data.experiments
  }
  async putExperiment(env: string, experiment: Experiment, reason: string) {
    return (
      await this.#call<Experiment>(
        'PUT',
        `/observe/experiments/${encodeURIComponent(experiment.key)}`,
        {
          environment: env,
          experiment,
          reason,
        },
      )
    ).data
  }
  async experimentResults(env: string, key: string) {
    const q = new URLSearchParams({ environment: env })
    return (
      await this.#call<ExperimentResults>(
        'GET',
        `/observe/experiments/${encodeURIComponent(key)}/results?${q}`,
      )
    ).data
  }
  /**
   * The data requests (the `observe.subject.*` entries of the Observe audit log), newest first
   * (FR-8 of the console API data PRD). The API gives them to the admin role only.
   */
  async dataRequests(env: string) {
    return (await this.observeAudit(env))
      .filter(e => e.action.startsWith('observe.subject.'))
      .sort((a, b) => b.seq - a.seq)
  }
  /** Exports the data of one person. The reason is optional (DEC-8 of the console API data PRD). */
  async exportSubject(env: string, subject: string, reason = '') {
    const q = new URLSearchParams({ environment: env, ...(reason ? { reason } : {}) })
    return (
      await this.#call<SubjectExport>(
        'GET',
        `/observe/subjects/${encodeURIComponent(subject)}?${q}`,
      )
    ).data
  }
  async deleteSubject(env: string, subject: string, reason: string) {
    const q = new URLSearchParams({ environment: env, reason })
    await this.#call('DELETE', `/observe/subjects/${encodeURIComponent(subject)}?${q}`)
  }
  /** The issues. With `day`, each issue has the error records of the last 24 hours (`hours`). */
  async issues(env: string, state?: string, day = false) {
    const q = new URLSearchParams({
      environment: env,
      ...(state ? { state } : {}),
      ...(day ? { hours: '24' } : {}),
    })
    return (await this.#call<{ issues: Issue[] }>('GET', `/observe/issues?${q}`)).data.issues
  }
  async issue(env: string, fingerprint: string, limit = 10) {
    const q = new URLSearchParams({ environment: env, limit: String(limit) })
    return (
      await this.#call<{
        issue: Issue
        events: IssueEvent[]
        codeHosts?: Record<string, CodeHostKind>
      }>('GET', `/observe/issues/${encodeURIComponent(fingerprint)}?${q}`)
    ).data
  }
  async putIssueState(
    env: string,
    fingerprint: string,
    state: IssueState,
    release: string,
    reason: string,
  ) {
    return (
      await this.#call<IssueStatus>('PUT', `/observe/issues/${encodeURIComponent(fingerprint)}`, {
        environment: env,
        state,
        ...(release ? { release } : {}),
        reason,
      })
    ).data
  }
  /** The spans of a trace, or `[]` when the trace is not kept (sampling, retention). */
  async trace(env: string, traceId: string): Promise<SpanRecord[]> {
    try {
      const q = new URLSearchParams({ environment: env })
      return (await this.#call<{ spans: SpanRecord[] }>('GET', `/observe/traces/${traceId}?${q}`))
        .data.spans
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return []
      throw e
    }
  }
  /**
   * A trace with the code metadata of its releases (`<service>@<release>`), the code hosts and
   * `truncated` (FR-1, NFR-1 of the code links PRD). A missing trace gives no spans.
   */
  async traceDetail(
    env: string,
    traceId: string,
  ): Promise<{
    spans: SpanRecord[]
    releases: Record<string, ReleaseCode>
    codeHosts: Record<string, CodeHostKind>
    truncated: boolean
  }> {
    try {
      const q = new URLSearchParams({ environment: env })
      const { data } = await this.#call<{
        spans: SpanRecord[]
        releases?: Record<string, ReleaseCode>
        codeHosts?: Record<string, CodeHostKind>
        truncated?: boolean
      }>('GET', `/observe/traces/${traceId}?${q}`)
      return {
        spans: data.spans,
        releases: data.releases ?? {},
        codeHosts: data.codeHosts ?? {},
        truncated: data.truncated ?? false,
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404)
        return { spans: [], releases: {}, codeHosts: {}, truncated: false }
      throw e
    }
  }
  /** The files with telemetry, or the lines of one file (`GET /observe/code`, FR-18). */
  async code(
    env: string,
    query: { file?: string; days: number },
  ): Promise<{ files?: CodeFile[]; file?: string; service?: string; lines?: CodeLine[] }> {
    const q = new URLSearchParams({
      environment: env,
      days: String(query.days),
      ...(query.file ? { file: query.file } : {}),
    })
    return (
      await this.#call<{ files?: CodeFile[]; file?: string; service?: string; lines?: CodeLine[] }>(
        'GET',
        `/observe/code?${q}`,
      )
    ).data
  }
  /** The log records of a trace, in the day around a time, newest first. */
  async traceLogs(env: string, traceId: string, around: string) {
    const at = Date.parse(around)
    const q = new URLSearchParams({
      environment: env,
      traceId,
      from: new Date(at - 43_200_000).toISOString(),
      to: new Date(at + 43_200_000).toISOString(),
      limit: '50',
    })
    return (await this.#call<{ logs: LogRecord[] }>('GET', `/observe/logs?${q}`)).data.logs
  }
  /**
   * The traces of the last `hours` hours that match, newest first, and the facets of the same
   * search (FR-10).
   */
  /**
   * The traces of the search and its facets. `window` gives the range; with none, the range is the
   * last `hours` hours to now.
   */
  async searchTraces(
    env: string,
    search: TraceListQuery,
    hours = 24 * 7,
    window?: { from: string; to: string },
  ) {
    const to = Date.now()
    const q = new URLSearchParams({
      environment: env,
      from: window?.from ?? new Date(to - hours * 3_600_000).toISOString(),
      to: window?.to ?? new Date(to + 1).toISOString(),
      ...(search.service ? { service: search.service } : {}),
      ...(search.name ? { name: search.name } : {}),
      ...(search.errors ? { errors: 'true' } : {}),
      ...(search.release ? { release: search.release } : {}),
      ...(search.minDurationMs === undefined
        ? {}
        : { minDurationMs: String(search.minDurationMs) }),
      ...(search.maxDurationMs === undefined
        ? {}
        : { maxDurationMs: String(search.maxDurationMs) }),
    })
    return (
      await this.#call<{ traces: TraceSummary[]; facets: TraceFacets }>(
        'GET',
        `/observe/traces?${q}`,
      )
    ).data
  }
  /** The AI spans of the last `days` days, for each provider and model. */
  async aiUsage(env: string, days = 7) {
    const to = Date.now()
    const q = new URLSearchParams({
      environment: env,
      from: new Date(to - days * 86_400_000).toISOString(),
      to: new Date(to + 1).toISOString(),
    })
    return (await this.#call<{ models: AiModelUsage[] }>('GET', `/observe/ai?${q}`)).data.models
  }
  /** The log records of a search (FR-17): the text and the `trace:`, `span:` and `code:` fields. `from` replaces the start of the last `days` days. */
  async searchLogs(env: string, search: LogSearchFields, days = 7, from?: string) {
    const to = Date.now()
    const q = new URLSearchParams({
      environment: env,
      from: from ?? new Date(to - days * 86_400_000).toISOString(),
      to: new Date(to + 1).toISOString(),
      limit: '100',
      ...(search.q ? { q: search.q } : {}),
      ...(search.traceId ? { traceId: search.traceId } : {}),
      ...(search.spanId ? { spanId: search.spanId } : {}),
      ...(search.codeFile ? { codeFile: search.codeFile } : {}),
      ...(search.codeLine ? { codeLine: String(search.codeLine) } : {}),
    })
    return (await this.#call<{ logs: LogRecord[] }>('GET', `/observe/logs?${q}`)).data.logs
  }
  /** The alerts of an environment, or `null` when the host has no config store (`404`). */
  async alerts(env: string): Promise<AlertsView | null> {
    try {
      return (await this.#call<AlertsView>('GET', `/observe/alerts?environment=${env}`)).data
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null
      throw e
    }
  }
  async putAlertRule(env: string, rule: AlertRule, reason: string) {
    return (
      await this.#call<AlertRule>('PUT', `/observe/alerts/rules/${encodeURIComponent(rule.id)}`, {
        environment: env,
        rule,
        reason,
      })
    ).data
  }
  async putAlertChannel(
    env: string,
    id: string,
    channel: Omit<AlertChannel, 'id' | 'secret'>,
    reason: string,
  ) {
    return (
      await this.#call<AlertChannel>('PUT', `/observe/alerts/channels/${encodeURIComponent(id)}`, {
        environment: env,
        channel,
        reason,
      })
    ).data
  }
  /** Sends a test alert to a channel that is not saved yet. */
  async testAlert(env: string, channel: Omit<AlertChannel, 'id' | 'secret'>) {
    await this.#call('POST', '/observe/alerts/test', { environment: env, channel })
  }
  /** The session replays of the last `days` days, newest first. */
  async replays(env: string, days = 7) {
    const to = Date.now()
    const q = new URLSearchParams({
      environment: env,
      from: new Date(to - days * 86_400_000).toISOString(),
      to: new Date(to + 1).toISOString(),
    })
    return (await this.#call<{ replays: ReplaySummary[] }>('GET', `/observe/replays?${q}`)).data
      .replays
  }
  /**
   * The replays of the last `days` days that match the filters, and the counts (FR-14). Less than
   * a day (the 1 h range of console WI-11) goes as `from` and `to`: `days` takes 1, 7 or 30.
   */
  async replayList(
    env: string,
    filters: { q: string; signal: string; days: number; minDurationMs?: number | undefined },
  ): Promise<ReplayListData> {
    const to = Date.now()
    const q = new URLSearchParams(
      filters.days < 1
        ? {
            environment: env,
            from: new Date(to - filters.days * 86_400_000).toISOString(),
            to: new Date(to + 1).toISOString(),
          }
        : { environment: env, days: String(filters.days) },
    )
    if (filters.q.trim()) q.set('q', filters.q.trim())
    if (filters.signal) q.append('signal', filters.signal)
    if (filters.minDurationMs) q.set('minDurationMs', String(filters.minDurationMs))
    return (await this.#call<ReplayListData>('GET', `/observe/replays?${q}`)).data
  }
  /** The rrweb events of a replay, in order, with its metadata and the gaps in its data. */
  async replay(env: string, id: string): Promise<ReplayData> {
    const q = new URLSearchParams({ environment: env })
    return (await this.#call<ReplayData>('GET', `/observe/replays/${encodeURIComponent(id)}?${q}`))
      .data
  }
  /** The ids of the traces of a replay that the backend kept (`GET /observe/replays/:id/traces`). */
  async replayTraces(env: string, id: string): Promise<string[]> {
    const q = new URLSearchParams({ environment: env })
    return (
      await this.#call<{ traces: string[] }>(
        'GET',
        `/observe/replays/${encodeURIComponent(id)}/traces?${q}`,
      )
    ).data.traces
  }
  /** The errors of a replay with their mapped frames and code (`GET /observe/replays/:id/errors`). */
  async replayErrors(env: string, id: string): Promise<ReplayError[]> {
    const q = new URLSearchParams({ environment: env })
    return (
      await this.#call<{ errors: ReplayError[] }>(
        'GET',
        `/observe/replays/${encodeURIComponent(id)}/errors?${q}`,
      )
    ).data.errors
  }
  /** The releases with source maps, or `null` when the backend keeps no source maps (`404`). */
  async sourceMapReleases(env: string): Promise<SourceMapRelease[] | null> {
    try {
      return (
        await this.#call<{ releases: SourceMapRelease[] }>(
          'GET',
          `/observe/releases?environment=${env}`,
        )
      ).data.releases
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null
      throw e
    }
  }
  /** The code metadata of all releases, or `null` when the backend keeps no Observe config. */
  async releaseCodes(
    env: string,
  ): Promise<{ releases: ReleaseCodeRecord[]; codeHosts: Record<string, CodeHostKind> } | null> {
    try {
      return (
        await this.#call<{
          releases: ReleaseCodeRecord[]
          codeHosts: Record<string, CodeHostKind>
        }>('GET', `/observe/code/releases?environment=${env}`)
      ).data
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null
      throw e
    }
  }

  /** Sets the code metadata of a service in a release (FR-11). */
  async putReleaseCode(
    env: string,
    release: string,
    code: { service: string; repositoryUrl?: string; commit?: string; pathMaps: PathMap[] },
    reason: string,
  ) {
    await this.#call('PUT', `/observe/releases/${encodeURIComponent(release)}`, {
      environment: env,
      ...code,
      reason,
    })
  }

  async putSourceMap(env: string, release: string, file: string, map: string, reason: string) {
    await this.#call('PUT', `/observe/releases/${encodeURIComponent(release)}/sourcemaps`, {
      environment: env,
      file,
      map,
      reason,
    })
  }
  async putEventsSchema(env: string, events: EventsFile, reason: string) {
    return (
      await this.#call<ObserveConfig>('PUT', '/observe/events-schema', {
        environment: env,
        events,
        reason,
      })
    ).data
  }
}

declare module '@ember/service' {
  interface Registry {
    api: ApiService
  }
}
