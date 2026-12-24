import {
  APPROVAL,
  GATES,
  RETREATS,
  ROLLBACK_FROM,
  behaviour,
  gateOpen,
  nextPhase,
} from '@benchdog-ts/migrate'
import type {
  Actor,
  Facts,
  ForwardPhase,
  MigrationAction,
  MigrationAttest,
  MigrationCheck,
  MigrationDetail,
  MigrationEvent,
  MigrationJob,
  MigrationSummary,
  Phase,
  Shape,
} from '@benchdog-ts/migrate'

import { Control } from './control.js'
import { MigrateError, Refused } from './errors.js'
import { ledgerTime } from './ledger.js'
import type { CheckRow, EventRow, JobRow, MigrationRow } from './ledger.js'
import type { Runtime } from './runtime.js'

/** A request, in a form that each HTTP framework can make. */
export interface AdminRequest {
  method: string
  /** The path after the mount point, for example `/migrations/normalize_email`. */
  path: string
  headers?: Record<string, string | string[] | undefined>
  /** The JSON body: the text, or the value that the framework parsed. */
  body?: unknown
}

/** An answer. `body` is a JSON value: send it with the status and the headers. */
export interface AdminResponse {
  status: number
  headers: Record<string, string>
  body: unknown
}

export interface AdminUser {
  id: string | number
  name?: string
}

export type AdminRole = 'viewer' | 'editor' | 'approver' | 'admin'

export interface AdminApiOptions {
  runtime: Runtime
  /** The person who sent the request, or null. */
  authenticate: (
    request: AdminRequest,
  ) => AdminUser | null | undefined | Promise<AdminUser | null | undefined>
  /** The role of a person in an environment, or null. */
  roleFor: (
    user: AdminUser,
    environment: string,
  ) => AdminRole | string | null | undefined | Promise<AdminRole | string | null | undefined>
  /** The environment of this app, for `roleFor`. The default is `production`. */
  environment?: string
  /** Starts the backfill on the job system of the host. */
  enqueue?: (id: string) => unknown
}

const RANK: Record<string, number> = { viewer: 1, editor: 2, approver: 3, admin: 4 }
const ACTIONS: readonly MigrationAction[] = [
  'advance',
  'retreat',
  'rollback',
  'pause',
  'resume',
  'retry',
  'ramp',
  'request',
  'withdraw',
  'approve',
  'verify',
  'backfill',
]
const TERMINAL: readonly Phase[] = ['closed', 'rolled_back']

/** An error with an HTTP status and a code (application/problem+json). */
class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
  }
}

const json = (body: unknown, status = 200): AdminResponse => ({
  status,
  headers: { 'content-type': 'application/json' },
  body,
})

const problem = (error: Problem): AdminResponse => ({
  status: error.status,
  headers: { 'content-type': 'application/problem+json' },
  body: {
    type: 'about:blank',
    title: error.message,
    status: error.status,
    code: error.code,
    ...error.extra,
  },
})

const time = (value: string): string => ledgerTime(value).toISOString()
const timeOrNull = (value: string | null): string | null => (value === null ? null : time(value))

const jobJson = (job: JobRow): MigrationJob => ({
  id: job.id,
  status: job.status,
  rowsDone: job.rows_done,
  rowsTotal: job.rows_total,
  batchSize: job.batch_size,
  attempts: job.attempts,
  throttleReason: job.throttle_reason,
  lastError: job.last_error,
  startedAt: timeOrNull(job.started_at),
  finishedAt: timeOrNull(job.finished_at),
})

const checkJson = (check: CheckRow): MigrationCheck => ({
  kind: check.kind,
  direction: check.direction,
  name: check.name,
  rowsCompared: check.rows_compared,
  mismatches: check.mismatches,
  sampleKeys: JSON.parse(check.sample_keys ?? '[]') as string[],
  ranAt: time(check.ran_at),
})

const eventJson = (event: EventRow): MigrationEvent => ({
  action: event.action,
  fromPhase: event.from_phase,
  toPhase: event.to_phase,
  fromStatus: event.from_status,
  toStatus: event.to_status,
  actorKind: event.actor_kind,
  actorId: event.actor_id,
  approvedBy: event.approved_by,
  reason: event.reason,
  at: time(event.at),
})

/** What an action needs from the request. */
interface ActCall {
  control: Control
  actor: Actor
  attest: MigrationAttest
  reason: string
  input: Record<string, unknown>
}

/** An action that only changes the status. */
const changer =
  (action: 'pause' | 'resume' | 'retry' | 'fail') =>
  ({ control, actor, reason }: ActCall): Promise<unknown> =>
    control.change(action, { actor, reason })

/** The reason of an action: a text of 1 to 1000 characters that is not blank. */
function reasonOf(reason: unknown): string {
  if (typeof reason !== 'string' || reason.trim() === '' || reason.length > 1000) {
    throw new Problem(422, 'INVALID', 'A reason (1 to 1000 characters) is required')
  }
  return reason
}

/** The attestations of the body. A value of a wrong type is not used. */
function attestOf(given: unknown): MigrationAttest {
  const attest: MigrationAttest = {}
  if (given === null || typeof given !== 'object' || Array.isArray(given)) return attest
  const { referenceCount, flagArchived, scaffoldingRemoved } = given as Record<string, unknown>
  if (typeof referenceCount === 'number') attest.referenceCount = referenceCount
  if (typeof flagArchived === 'boolean') attest.flagArchived = flagArchived
  if (typeof scaffoldingRemoved === 'boolean') attest.scaffoldingRemoved = scaffoldingRemoved
  return attest
}

/** The answer for an error of a request. Another error goes up. */
function failure(error: unknown): AdminResponse {
  if (error instanceof Problem) return problem(error)
  if (error instanceof Refused) {
    return problem(
      new Problem(409, 'REFUSED', error.message, { refusal: error.code, missing: error.missing }),
    )
  }
  if (error instanceof MigrateError) return problem(new Problem(422, 'INVALID', error.message))
  throw error
}

/**
 * The admin API of Benchdog Migrate, as one function from a request to an answer. The
 * dashboard uses it. Mount it at `<benchdog>/api/migrate` with the framework of the app.
 *
 *   GET  /migrations               viewer   { migrations: MigrationSummary[] }
 *   GET  /migrations/:id           viewer   MigrationDetail
 *   POST /migrations/:id/actions   editor   MigrationDetail
 *
 * A viewer reads. An editor operates. An approver approves the request of a different person,
 * for the cut over and the cleanup.
 */
export function adminApi(
  options: AdminApiOptions,
): (request: AdminRequest) => Promise<AdminResponse> {
  const { runtime, environment = 'production' } = options

  const signedIn = async (request: AdminRequest): Promise<AdminUser> => {
    const user = await options.authenticate(request)
    if (!user) throw new Problem(401, 'UNAUTHENTICATED', 'Sign in first')
    return user
  }

  const can = async (user: AdminUser, wanted: AdminRole): Promise<boolean> => {
    const actual = await options.roleFor(user, environment)
    return actual != null && (RANK[actual] ?? 0) >= RANK[wanted]!
  }

  const need = async (user: AdminUser, wanted: AdminRole): Promise<void> => {
    if (!(await can(user, wanted))) {
      throw new Problem(403, 'FORBIDDEN', `This needs the ${wanted} role in ${environment}`)
    }
  }

  const body = (request: AdminRequest): Record<string, unknown> => {
    let data: unknown = request.body
    if (typeof data === 'string' || data instanceof Uint8Array) {
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
      try {
        data = text === '' ? {} : JSON.parse(text)
      } catch {
        throw new Problem(422, 'INVALID', 'The body is not JSON')
      }
    }
    if (data == null) data = {}
    if (typeof data !== 'object' || Array.isArray(data)) {
      throw new Problem(422, 'INVALID', 'The body is a JSON object')
    }
    return data as Record<string, unknown>
  }

  const controlOf = async (encoded: string): Promise<Control> => {
    let id = encoded
    try {
      id = decodeURIComponent(encoded)
    } catch {
      // The text is the id.
    }
    const manifest = runtime.manifests.get(id)
    if (!manifest) throw new Problem(404, 'NOT_FOUND', `No migration "${id}"`)
    if (!(await runtime.ledger.find(id))) {
      throw new Problem(404, 'NOT_FOUND', `The migration "${id}" is not in the ledger`)
    }
    return new Control(runtime, manifest)
  }

  const summary = async (
    control: Control,
    row: MigrationRow,
    known?: Facts,
  ): Promise<MigrationSummary> => {
    const { manifest } = control
    const facts = known ?? (await control.facts(row))
    const to = TERMINAL.includes(row.phase) ? null : nextPhase(row.phase)
    const gates = to
      ? GATES[to as Exclude<ForwardPhase, 'planned'>].map(gate => ({
          name: gate,
          open: gateOpen(gate, facts, manifest.policy),
        }))
      : []
    const job = await runtime.ledger.job(manifest.id, 'backfill')
    const request = await control.pendingRequest(row)
    return {
      id: manifest.id,
      phase: row.phase,
      status: row.status,
      readPercent: row.read_percent,
      owner: manifest.owner,
      deadline: manifest.deadline,
      flag: manifest.flag,
      shape: manifest.shape as Shape,
      table: manifest.source.table,
      phaseEnteredAt: time(row.phase_entered_at),
      next: to,
      gates,
      needsApproval: to !== null && APPROVAL.includes(to),
      pendingRequest: request && {
        by: request.actor_id,
        to: request.to_phase,
        at: time(request.at),
        reason: request.reason,
      },
      backfill: job
        ? {
            status: job.status,
            rowsDone: job.rows_done,
            rowsTotal: job.rows_total,
            throttleReason: job.throttle_reason,
          }
        : null,
    }
  }

  const summaries = async (): Promise<MigrationSummary[]> => {
    const out: MigrationSummary[] = []
    for (const row of await runtime.ledger.all()) {
      const manifest = runtime.manifests.get(row.id)
      if (manifest) out.push(await summary(new Control(runtime, manifest), row))
    }
    return out
  }

  const detail = async (control: Control, user: AdminUser): Promise<MigrationDetail> => {
    const row = await control.row()
    const { manifest } = control
    const { ledger } = runtime
    const facts = await control.facts(row)
    const variant = runtime.variant(manifest, await runtime.freshState(manifest.id), null)
    return {
      ...(await summary(control, row, facts)),
      planHash: manifest.planHash,
      source: { table: manifest.source.table, columns: manifest.source.columns },
      target: { table: manifest.target.table, columns: manifest.target.columns },
      policy: manifest.policy,
      ramp: manifest.ramp,
      facts: facts as Record<string, unknown>,
      behaviour: behaviour(row.phase, row.status, variant),
      retreats: [...(RETREATS[row.phase] ?? [])],
      canRollback: ROLLBACK_FROM.includes(row.phase),
      jobs: (await ledger.jobs(manifest.id, 'backfill')).slice(-10).map(jobJson),
      checks: (await ledger.checks(manifest.id, 20)).map(checkJson),
      events: (await ledger.events(manifest.id)).map(eventJson),
      auditValid: await ledger.eventsValid(manifest.id),
      permissions: { operate: await can(user, 'editor'), approve: await can(user, 'approver') },
    }
  }

  /** What each action does in the control. */
  const performers: Record<MigrationAction, (call: ActCall) => Promise<unknown>> = {
    advance: ({ control, actor, attest, reason }) => control.advance({ actor, attest, reason }),
    retreat: ({ control, actor, reason, input }) =>
      control.retreat({ to: String(input.to ?? '') as Phase, actor, reason }),
    rollback: ({ control, actor, reason }) => control.rollback({ actor, reason }),
    pause: changer('pause'),
    resume: changer('resume'),
    retry: changer('retry'),
    ramp: ({ control, actor, reason, input }) =>
      control.ramp(input.percent as number, { actor, reason }),
    request: ({ control, actor, reason }) => control.request({ actor, reason }),
    withdraw: ({ control, actor, reason }) => control.withdraw({ actor, reason }),
    approve: ({ control, actor, attest, reason }) => control.approve({ actor, attest, reason }),
    verify: ({ control, input }) =>
      runtime.verifier(control.id).run(input.direction === 'reverse' ? 'reverse' : 'forward'),
    backfill: async ({ control }) => {
      if (!options.enqueue) {
        throw new MigrateError(
          'This app has no job system for the backfill. Run `benchdog-migrate backfill`.',
        )
      }
      await options.enqueue(control.id)
    },
  }

  const act = async (
    control: Control,
    user: AdminUser,
    input: Record<string, unknown>,
  ): Promise<AdminResponse> => {
    const action = input.action as MigrationAction
    if (!ACTIONS.includes(action)) {
      throw new Problem(422, 'INVALID', `"action" is one of: ${ACTIONS.join(', ')}`)
    }
    await need(user, action === 'approve' ? 'approver' : 'editor')
    const actor: Actor = { kind: 'person', id: String(user.id) }
    const reason = reasonOf(input.reason)
    const attest = attestOf(input.attest)
    await performers[action]({ control, actor, attest, reason, input })
    return json(await detail(control, user))
  }

  const route = async (request: AdminRequest): Promise<AdminResponse> => {
    const user = await signedIn(request)
    const method = request.method.toUpperCase()
    const path = (request.path.split('?')[0] ?? '').replace(/\/$/, '')
    const one = /^\/migrations\/([^/]+)$/.exec(path)
    const actions = /^\/migrations\/([^/]+)\/actions$/.exec(path)
    if (method === 'GET' && path === '/migrations') {
      await need(user, 'viewer')
      return json({ migrations: await summaries() })
    }
    if (method === 'GET' && one) {
      await need(user, 'viewer')
      return json(await detail(await controlOf(one[1]!), user))
    }
    if (method === 'POST' && actions) {
      return await act(await controlOf(actions[1]!), user, body(request))
    }
    throw new Problem(404, 'NOT_FOUND', `No route for ${method} ${path}`)
  }

  return async request => {
    try {
      return await route(request)
    } catch (error) {
      return failure(error)
    }
  }
}
