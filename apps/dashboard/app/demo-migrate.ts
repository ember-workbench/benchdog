// The Migrate admin API in memory, for the live demo and the tests. It uses the real phase machine
// of `@benchdog-ts/migrate`. The facts of the gates are plain data: no database is behind them.
import {
  APPROVAL,
  GATES,
  RETREATS,
  ROLLBACK_FROM,
  behaviour,
  gateOpen,
  nextPhase,
  transition,
} from '@benchdog-ts/migrate'
import type {
  Facts,
  ForwardPhase,
  MigrationActionInput,
  MigrationCheck,
  MigrationDetail,
  MigrationEvent,
  MigrationJob,
  MigrationSummary,
  Phase,
  Shape,
  Status,
  VerifyPolicy,
} from '@benchdog-ts/migrate'

import type { Role } from './services/api.ts'

/** A migration of the demo: the fields that the API does not compute. */
export interface DemoMigration {
  id: string
  phase: Phase
  status: Status
  readPercent: number
  owner: string
  deadline: string | null
  flag: string
  shape: Shape
  table: string
  phaseEnteredAt: string
  planHash: string
  source: { table: string; columns: string[] }
  target: { table: string; columns: string[] }
  policy: VerifyPolicy
  ramp: number[]
  facts: Facts
  jobs: MigrationJob[]
  checks: MigrationCheck[]
  /** The events, oldest first. */
  events: MigrationEvent[]
  auditValid: boolean
}

const POLICY: VerifyPolicy = {
  fullDiff: true,
  shadowReads: true,
  minSamples: 1000,
  offlineBudget: 0,
  shadowRate: 0.001,
  soakHours: 72,
}

interface EventInput extends Partial<MigrationEvent> {
  action: string
  from: Phase | null
  to: Phase
  actorId: string
  at: string
  reason: string | null
}

const event = ({ from, to, ...rest }: EventInput): MigrationEvent => ({
  fromPhase: from,
  toPhase: to,
  fromStatus: from === null ? null : 'active',
  toStatus: 'active',
  actorKind: rest.actorId === 'benchdog-migrate' ? 'automation' : 'person',
  approvedBy: null,
  ...rest,
})

const FORWARD: ForwardPhase[] = [
  'planned',
  'expanded',
  'dual_writing',
  'backfilling',
  'backfilled',
  'verifying',
  'reads_ramping',
  'cut_over',
  'soaking',
]

/** The events of a migration that went from `planned` to `phase`, one phase for each day. */
function history(phase: ForwardPhase, actorId: string, day: number): MigrationEvent[] {
  const at = (n: number) => `2026-11-${String(day + n).padStart(2, '0')}T09:30:00.000Z`
  const create = { action: 'create', from: null, to: 'planned', actorId } as const
  const events = [event({ ...create, at: at(0), reason: 'Plan the migration' })]
  for (let i = 1; i <= FORWARD.indexOf(phase); i++) {
    const to = FORWARD[i]!
    const auto = to === 'backfilled' || to === 'soaking'
    events.push(
      event({
        action: 'advance',
        from: FORWARD[i - 1]!,
        to,
        actorId: auto ? 'benchdog-migrate' : actorId,
        at: at(i),
        reason: auto ? null : `Go to ${to.replace('_', ' ')}`,
        ...(APPROVAL.includes(to) ? { approvedBy: 'bram@example.com' } : {}),
      }),
    )
  }
  return events
}

const DONE = { expandApplied: true, writers: { registered: 3, ready: 3 }, oldBuildsDrained: true }
const VERIFIED = {
  ...DONE,
  jobs: { total: 1, succeeded: 1 },
  rowsRemaining: 0,
  invariantsPassed: true,
  offlineMismatches: 0,
  fullDiffPassed: true,
}

/** One job of a backfill: the first try, with no error. */
const jobOf = (job: Partial<MigrationJob> & Pick<MigrationJob, 'status' | 'batchSize'>) => ({
  id: 1,
  rowsDone: 0,
  rowsTotal: null,
  attempts: 1,
  throttleReason: null,
  lastError: null,
  startedAt: null,
  finishedAt: null,
  ...job,
})

/** One check with no mismatch. */
const checkOf = (
  check: Pick<MigrationCheck, 'kind' | 'direction' | 'rowsCompared' | 'ranAt'> & { name?: string },
): MigrationCheck => ({ name: null, mismatches: 0, sampleKeys: [], ...check })

const DEFAULTS = { policy: POLICY, ramp: [1, 10, 50, 100], auditValid: true }

/** A backfill that waits for the replication lag. */
const EMAIL_BACKFILL: DemoMigration = {
  ...DEFAULTS,
  id: 'users-email-citext',
  phase: 'backfilling',
  status: 'active',
  readPercent: 0,
  owner: 'Identity Team',
  deadline: '2027-01-15',
  flag: 'migrate.users-email-citext',
  shape: 'same_table',
  table: 'users',
  phaseEnteredAt: '2026-11-27T09:30:00.000Z',
  planHash: '3f9a1c7be2d04586a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718',
  source: { table: 'users', columns: ['email'] },
  target: { table: 'users', columns: ['email_ci'] },
  facts: { ...DONE, jobs: { total: 1, succeeded: 0 }, rowsRemaining: 2_360_000 },
  jobs: [
    jobOf({
      status: 'running',
      rowsDone: 1_840_000,
      rowsTotal: 4_200_000,
      batchSize: 2000,
      throttleReason: 'replication_lag',
      startedAt: '2026-11-27T09:31:10.000Z',
    }),
  ],
  checks: [],
  events: history('backfilling', 'ana@example.com', 24),
}

/** Reads at 100%, with a request for the cut over. */
const TOTAL_CUT_OVER: DemoMigration = {
  ...DEFAULTS,
  id: 'orders-total-cents',
  phase: 'reads_ramping',
  status: 'active',
  readPercent: 100,
  owner: 'Payments Team',
  deadline: '2026-12-20',
  flag: 'migrate.orders-total-cents',
  shape: 'same_table',
  table: 'orders',
  phaseEnteredAt: '2026-11-26T09:30:00.000Z',
  planHash: 'b7e2409d51c3a86f0e1d2c3b4a5968778695a4b3c2d1e0f9a8b7c6d5e4f3a2b1',
  source: { table: 'orders', columns: ['total', 'currency'] },
  target: { table: 'orders', columns: ['total_cents', 'currency_code'] },
  facts: { ...VERIFIED, shadow: { compared: 52_340, mismatches: 3 } },
  jobs: [
    jobOf({
      status: 'succeeded',
      rowsDone: 912_400,
      rowsTotal: 912_400,
      batchSize: 5000,
      startedAt: '2026-11-23T09:31:00.000Z',
      finishedAt: '2026-11-23T11:02:44.000Z',
    }),
  ],
  checks: [
    checkOf({
      kind: 'invariant',
      direction: 'forward',
      name: 'total_cents = round(total * 100)',
      rowsCompared: 912_400,
      ranAt: '2026-11-25T10:00:00.000Z',
    }),
    checkOf({
      kind: 'full_diff',
      direction: 'forward',
      rowsCompared: 912_400,
      ranAt: '2026-11-25T10:20:00.000Z',
    }),
  ],
  events: [
    ...history('reads_ramping', 'ana@example.com', 20),
    ...[1, 10, 50, 100].map((percent, i) =>
      event({
        action: 'ramp',
        from: 'reads_ramping',
        to: 'reads_ramping',
        actorId: 'ana@example.com',
        at: `2026-11-${27 + i}T14:00:00.000Z`,
        reason: `Reads at ${percent}%`,
      }),
    ),
    event({
      action: 'request',
      from: 'reads_ramping',
      to: 'cut_over',
      actorId: 'ana@example.com',
      at: '2026-12-01T09:12:00.000Z',
      reason: 'The shadow reads match for one day at 100%',
    }),
  ],
}

/** A soak after the cut over, with the reverse verify. */
const SESSION_SOAK: DemoMigration = {
  ...DEFAULTS,
  id: 'sessions-to-redis',
  phase: 'soaking',
  status: 'active',
  readPercent: 100,
  owner: 'Platform Team',
  deadline: null,
  flag: 'migrate.sessions-to-redis',
  shape: 'cross_store',
  table: 'sessions',
  phaseEnteredAt: '2026-11-30T09:30:00.000Z',
  planHash: '0c4d8e2f6a1b3c5d7e9f0a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5',
  source: { table: 'sessions', columns: ['data', 'expires_at'] },
  target: { table: 'session:{id}', columns: ['data', 'ttl'] },
  ramp: [5, 25, 100],
  facts: {
    ...VERIFIED,
    shadow: { compared: 18_200, mismatches: 0 },
    reverseVerifyRunning: true,
    soakHoursElapsed: 31.5,
    reverseMismatches: 0,
    cleanupDeployed: false,
  },
  jobs: [
    jobOf({
      status: 'succeeded',
      rowsDone: 64_120,
      rowsTotal: 64_120,
      batchSize: 1000,
      startedAt: '2026-11-25T09:31:00.000Z',
      finishedAt: '2026-11-25T09:48:12.000Z',
    }),
  ],
  checks: [
    checkOf({
      kind: 'full_diff',
      direction: 'reverse',
      rowsCompared: 64_120,
      ranAt: '2026-12-01T06:00:00.000Z',
    }),
    checkOf({
      kind: 'full_diff',
      direction: 'forward',
      rowsCompared: 64_120,
      ranAt: '2026-11-27T08:00:00.000Z',
    }),
  ],
  events: history('soaking', 'chidi@example.com', 22),
}

/** A backfill that failed 5 times. */
const ADDRESS_FAILURE: DemoMigration = {
  ...DEFAULTS,
  id: 'invoices-address-split',
  phase: 'backfilling',
  status: 'failed',
  readPercent: 0,
  owner: 'Billing Team',
  deadline: '2026-12-10',
  flag: 'migrate.invoices-address-split',
  shape: 'move_field',
  table: 'invoices',
  phaseEnteredAt: '2026-11-28T09:30:00.000Z',
  planHash: 'd41e7a9c03b5f2681a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7081',
  source: { table: 'invoices', columns: ['billing_address'] },
  target: { table: 'invoice_addresses', columns: ['street', 'city', 'postal_code', 'country'] },
  facts: { ...DONE, jobs: { total: 1, succeeded: 0 }, rowsRemaining: 187_300 },
  jobs: [
    jobOf({
      status: 'failed',
      rowsDone: 41_500,
      rowsTotal: 228_800,
      batchSize: 500,
      attempts: 5,
      lastError: 'PG::LockNotAvailable: canceling statement due to lock timeout',
      startedAt: '2026-11-28T09:31:00.000Z',
    }),
  ],
  checks: [],
  events: [
    ...history('backfilling', 'dalia@example.com', 25),
    event({
      action: 'fail',
      from: 'backfilling',
      to: 'backfilling',
      actorId: 'benchdog-migrate',
      at: '2026-11-28T10:04:31.000Z',
      reason: 'The backfill job failed 5 times',
      toStatus: 'failed',
    }),
  ],
}

/** The migrations of the live demo: a backfill, a request for the cut over, a soak, a failure. */
export function demoMigrations(): DemoMigration[] {
  // The API changes the migrations, so each caller gets its own copy.
  return structuredClone([EMAIL_BACKFILL, TOTAL_CUT_OVER, SESSION_SOAK, ADDRESS_FAILURE])
}

const RANK: Record<Role, number> = { viewer: 1, editor: 2, approver: 3, admin: 4 }

/** The request for the next phase that has no answer, or null. */
function pendingRequest(m: DemoMigration): MigrationEvent | null {
  let pending: MigrationEvent | null = null
  for (const e of m.events) {
    if (e.action === 'request') pending = e
    else if (e.action === 'withdraw' || e.fromPhase !== e.toPhase) pending = null
  }
  return pending && pending.fromPhase === m.phase ? pending : null
}

const terminal = (phase: Phase) => phase === 'closed' || phase === 'rolled_back'

/** The facts of the gates. The attest facts come from the action only, as in the runtimes. */
const facts = (m: DemoMigration, attest: MigrationActionInput['attest'] = {}): Facts => ({
  ...m.facts,
  readPercent: m.readPercent,
  referenceCount: attest.referenceCount ?? null,
  flagArchived: attest.flagArchived === true,
  scaffoldingRemoved: attest.scaffoldingRemoved === true,
})

const gatesOf = (m: DemoMigration, next: Phase) =>
  GATES[next as keyof typeof GATES].map(name => ({
    name,
    open: gateOpen(name, facts(m), m.policy),
  }))

const requestOf = (e: MigrationEvent) => ({
  by: e.actorId,
  to: e.toPhase,
  at: e.at,
  reason: e.reason,
})

const backfillOf = ({ status, rowsDone, rowsTotal, throttleReason }: MigrationJob) => ({
  status,
  rowsDone,
  rowsTotal,
  throttleReason,
})

function summary(m: DemoMigration): MigrationSummary {
  const next = terminal(m.phase) ? null : nextPhase(m.phase)
  const job = m.jobs.at(-1)
  const request = pendingRequest(m)
  return {
    id: m.id,
    phase: m.phase,
    status: m.status,
    readPercent: m.readPercent,
    owner: m.owner,
    deadline: m.deadline,
    flag: m.flag,
    shape: m.shape,
    table: m.table,
    phaseEnteredAt: m.phaseEnteredAt,
    next,
    gates: next ? gatesOf(m, next) : [],
    needsApproval: next !== null && APPROVAL.includes(next),
    pendingRequest: request && requestOf(request),
    backfill: job ? backfillOf(job) : null,
  }
}

/** The variation of the managed flag, for an actor that the ramp does not select. */
const variant = (m: DemoMigration) =>
  m.phase === 'verifying' || (m.phase === 'reads_ramping' && m.readPercent < 100) ? 'shadow' : 'new'

function detail(m: DemoMigration, role: Role | null): MigrationDetail {
  const can = (wanted: Role) => role !== null && RANK[role] >= RANK[wanted]
  return {
    ...summary(m),
    planHash: m.planHash,
    source: m.source,
    target: m.target,
    policy: m.policy,
    ramp: m.ramp,
    facts: { ...facts(m) },
    behaviour: behaviour(m.phase, m.status, variant(m)),
    retreats: [...(RETREATS[m.phase] ?? [])],
    canRollback: ROLLBACK_FROM.includes(m.phase),
    jobs: m.jobs.slice(-10),
    checks: m.checks.slice(0, 20),
    events: m.events,
    auditValid: m.auditValid,
    permissions: { operate: can('editor'), approve: can('approver') },
  }
}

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

const refused = (code: string, missing: string[] = []) =>
  new Problem(
    409,
    'REFUSED',
    `The phase machine refused the action: ${code}${missing.length ? ` (${missing.join(', ')})` : ''}`,
    { refusal: code, missing },
  )

const ACTIONS = [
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

/** One action of a user on a migration. */
interface Act {
  m: DemoMigration
  input: MigrationActionInput
  user: string
  now: string
}

/** Adds an event to the migration, with its state of now. */
const note = (
  { m, input, user, now }: Act,
  action: string,
  to: Phase,
  rest: Partial<MigrationEvent> = {},
) =>
  m.events.push({
    ...event({ action, from: m.phase, to, actorId: user, at: now, reason: input.reason }),
    fromStatus: m.status,
    toStatus: m.status,
    ...rest,
  })

type Transition = 'advance' | 'retreat' | 'rollback' | 'pause' | 'resume' | 'retry'

/** Asks the phase machine, then writes the new state and its event. */
function commit(
  a: Act,
  action: Transition,
  request: { to?: Phase; actorId?: string; approvedBy?: string } = {},
): void {
  const { m, input, user, now } = a
  const by = request.actorId ?? user
  const result = transition(
    m,
    {
      action,
      actor: { kind: 'person', id: by },
      ...(request.to ? { to: request.to } : {}),
      ...(request.approvedBy ? { approval: { by: request.approvedBy } } : {}),
      facts: facts(m, input.attest),
    },
    m.policy,
  )
  if (!result.ok) throw refused(result.code, result.missing)
  note(a, action, result.phase, {
    actorId: by,
    toStatus: result.status,
    approvedBy: request.approvedBy ?? null,
  })
  const moved = result.phase !== m.phase
  m.status = result.status
  if (moved) enter(m, result.phase, now, action)
}

/** What changes when a migration goes into a phase. */
function enter(m: DemoMigration, phase: Phase, now: string, action: Transition): void {
  m.phase = phase
  m.phaseEnteredAt = now
  if (phase === 'cut_over' && action === 'advance') m.readPercent = 100
  if (phase === 'verifying' || phase === 'reads_ramping') {
    m.readPercent = 0
    m.facts = { ...m.facts, shadow: { compared: 0, mismatches: 0 } }
  }
  if (phase === 'soaking') m.facts = { ...m.facts, soakHoursElapsed: 0 }
}

const nextOf = (m: DemoMigration) => (terminal(m.phase) ? null : nextPhase(m.phase))

/** Does an action on a migration, as `Control` of the runtimes does. It throws a `Problem`. */
function act(a: Act): void {
  const { m, input } = a
  switch (input.action) {
    case 'advance': {
      const next = nextOf(m)
      return commit(a, 'advance', next ? { to: next } : {})
    }
    case 'retreat':
      return commit(a, 'retreat', input.to ? { to: input.to } : {})
    case 'rollback':
    case 'pause':
    case 'resume':
      return commit(a, input.action)
    default:
      return actOnWork(a)
  }
}

/** The actions on the jobs, the reads and the checks. */
function actOnWork(a: Act): void {
  switch (a.input.action) {
    case 'retry':
      return retry(a)
    case 'ramp':
      return ramp(a)
    case 'verify':
      return verify(a)
    case 'backfill':
      return backfill(a)
    default:
      return actOnRequest(a)
  }
}

/** The actions on the request for the approval of the next phase. */
function actOnRequest(a: Act): void {
  const { m, input, user } = a
  if (input.action === 'request') {
    note(a, 'request', phaseToRequest(m))
    return
  }
  const pending = pendingRequest(m)
  if (!pending) throw refused('no_request')
  if (input.action === 'withdraw') note(a, 'withdraw', pending.toPhase)
  else commit(a, 'advance', { to: pending.toPhase, actorId: pending.actorId, approvedBy: user })
}

/** The next phase, when it needs an approval. */
function phaseToRequest(m: DemoMigration): Phase {
  const next = nextOf(m)
  if (next === null) throw refused('terminal')
  if (!APPROVAL.includes(next)) throw refused('no_approval_needed')
  if (m.status !== 'active') throw refused('not_active')
  return next
}

function retry(a: Act): void {
  commit(a, 'retry')
  a.m.jobs = a.m.jobs.map(job =>
    job.status === 'failed' ? { ...job, status: 'pending', attempts: 0 } : job,
  )
}

const isPercent = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 100

function ramp(a: Act): void {
  const { m, input } = a
  if (m.phase !== 'reads_ramping' || m.status !== 'active') throw refused('not_ramping')
  const { percent } = input
  if (!isPercent(percent))
    throw new Problem(422, 'INVALID', 'The percent must be a whole number from 0 to 100.')
  note(a, 'ramp', m.phase)
  m.readPercent = percent
}

function verify({ m, input, now }: Act): void {
  const reverse = input.direction === 'reverse'
  m.checks.unshift(
    checkOf({
      kind: 'full_diff',
      direction: reverse ? 'reverse' : 'forward',
      rowsCompared: m.jobs.at(-1)?.rowsTotal ?? 0,
      ranAt: now,
    }),
  )
  m.facts = reverse
    ? { ...m.facts, reverseVerifyRunning: true, reverseMismatches: 0 }
    : { ...m.facts, invariantsPassed: true, offlineMismatches: 0, fullDiffPassed: true }
}

function backfill({ m, now }: Act): void {
  const job = m.jobs.at(-1)
  if (job && job.status !== 'succeeded')
    m.jobs = [...m.jobs.slice(0, -1), { ...job, status: 'running', startedAt: now }]
}

const json = (body: unknown) => Response.json(body)

const problem = (e: Problem) =>
  new Response(
    JSON.stringify({
      type: 'about:blank',
      title: e.message,
      status: e.status,
      code: e.code,
      ...e.extra,
    }),
    { status: e.status, headers: { 'content-type': 'application/problem+json' } },
  )

export interface MigrateApiOptions {
  migrations: DemoMigration[]
  /** The path of the API, for example `/api/migrate`. */
  basePath: string
  /** The id of the signed-in user, or null. */
  user: () => string | null
  /** The role of the user in the environment of the app. */
  role: () => Role | null
}

/**
 * The Migrate admin API on a list in memory. The result answers a request to `basePath`, and
 * gives null for each other path.
 */
export function migrateApi(
  options: MigrateApiOptions,
): (request: Request) => Promise<Response | null> {
  return async request => {
    const { pathname } = new URL(request.url)
    if (!pathname.startsWith(`${options.basePath}/`)) return null
    const path = pathname.slice(options.basePath.length).replace(/\/$/, '')
    try {
      const user = options.user()
      if (user === null) throw new Problem(401, 'UNAUTHENTICATED', 'Sign in first')
      return json(await answer(options, request, { path, user }))
    } catch (e) {
      if (e instanceof Problem) return problem(e)
      throw e
    }
  }
}

function need({ role: roleOf }: MigrateApiOptions, wanted: Role): void {
  const role = roleOf()
  if (role === null || RANK[role] < RANK[wanted])
    throw new Problem(403, 'FORBIDDEN', `This needs the ${wanted} role`)
}

function find({ migrations }: MigrateApiOptions, id: string): DemoMigration {
  const found = migrations.find(m => m.id === decodeURIComponent(id))
  if (!found) throw new Problem(404, 'NOT_FOUND', `No migration "${id}"`)
  return found
}

/** The body of the answer to a request. */
async function answer(
  options: MigrateApiOptions,
  request: Request,
  { path, user }: { path: string; user: string },
): Promise<unknown> {
  const [, id, actions] = /^\/migrations\/([^/]+)(\/actions)?$/.exec(path) ?? []
  if (request.method === 'GET' && path === '/migrations') {
    need(options, 'viewer')
    return { migrations: options.migrations.map(summary) }
  }
  if (request.method === 'GET' && id && !actions) {
    need(options, 'viewer')
    return detail(find(options, id), options.role())
  }
  if (request.method === 'POST' && id && actions) {
    const m = find(options, id)
    const input = await readAction(options, request)
    act({ m, input, user, now: new Date().toISOString() })
    return detail(m, options.role())
  }
  throw new Problem(404, 'NOT_FOUND', `No route for ${request.method} ${path}`)
}

/** Reads and checks the action of a request. */
async function readAction(
  options: MigrateApiOptions,
  request: Request,
): Promise<MigrationActionInput> {
  const input = (await request.json()) as MigrationActionInput
  if (!ACTIONS.includes(input.action))
    throw new Problem(422, 'INVALID', `"action" is one of: ${ACTIONS.join(', ')}`)
  need(options, input.action === 'approve' ? 'approver' : 'editor')
  if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 1000)
    throw new Problem(422, 'INVALID', 'A reason (1 to 1000 characters) is required')
  return input
}
