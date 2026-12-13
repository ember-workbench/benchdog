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

const event = (
  action: string,
  from: Phase | null,
  to: Phase,
  actorId: string,
  at: string,
  reason: string | null,
  rest: Partial<MigrationEvent> = {},
): MigrationEvent => ({
  action,
  fromPhase: from,
  toPhase: to,
  fromStatus: from === null ? null : 'active',
  toStatus: 'active',
  actorKind: actorId === 'benchdog-migrate' ? 'automation' : 'person',
  actorId,
  approvedBy: null,
  reason,
  at,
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
  const events = [event('create', null, 'planned', actorId, at(0), 'Plan the migration')]
  for (let i = 1; i <= FORWARD.indexOf(phase); i++) {
    const to = FORWARD[i]!
    const approved = APPROVAL.includes(to) ? { approvedBy: 'bram@example.com' } : {}
    const auto = to === 'backfilled' || to === 'soaking'
    events.push(
      event(
        'advance',
        FORWARD[i - 1]!,
        to,
        auto ? 'benchdog-migrate' : actorId,
        at(i),
        auto ? null : `Go to ${to.replace('_', ' ')}`,
        approved,
      ),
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

/** The migrations of the live demo: a backfill, a request for the cut over, a soak, a failure. */
export function demoMigrations(): DemoMigration[] {
  return [
    {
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
      policy: POLICY,
      ramp: [1, 10, 50, 100],
      facts: { ...DONE, jobs: { total: 1, succeeded: 0 }, rowsRemaining: 2_360_000 },
      jobs: [
        {
          id: 1,
          status: 'running',
          rowsDone: 1_840_000,
          rowsTotal: 4_200_000,
          batchSize: 2000,
          attempts: 1,
          throttleReason: 'replication_lag',
          lastError: null,
          startedAt: '2026-11-27T09:31:10.000Z',
          finishedAt: null,
        },
      ],
      checks: [],
      events: history('backfilling', 'ana@example.com', 24),
      auditValid: true,
    },
    {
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
      policy: POLICY,
      ramp: [1, 10, 50, 100],
      facts: { ...VERIFIED, shadow: { compared: 52_340, mismatches: 3 } },
      jobs: [
        {
          id: 1,
          status: 'succeeded',
          rowsDone: 912_400,
          rowsTotal: 912_400,
          batchSize: 5000,
          attempts: 1,
          throttleReason: null,
          lastError: null,
          startedAt: '2026-11-23T09:31:00.000Z',
          finishedAt: '2026-11-23T11:02:44.000Z',
        },
      ],
      checks: [
        {
          kind: 'invariant',
          direction: 'forward',
          name: 'total_cents = round(total * 100)',
          rowsCompared: 912_400,
          mismatches: 0,
          sampleKeys: [],
          ranAt: '2026-11-25T10:00:00.000Z',
        },
        {
          kind: 'full_diff',
          direction: 'forward',
          name: null,
          rowsCompared: 912_400,
          mismatches: 0,
          sampleKeys: [],
          ranAt: '2026-11-25T10:20:00.000Z',
        },
      ],
      events: [
        ...history('reads_ramping', 'ana@example.com', 20),
        ...[1, 10, 50, 100].map((percent, i) =>
          event(
            'ramp',
            'reads_ramping',
            'reads_ramping',
            'ana@example.com',
            `2026-11-${27 + i}T14:00:00.000Z`,
            `Reads at ${percent}%`,
          ),
        ),
        event(
          'request',
          'reads_ramping',
          'cut_over',
          'ana@example.com',
          '2026-12-01T09:12:00.000Z',
          'The shadow reads match for one day at 100%',
        ),
      ],
      auditValid: true,
    },
    {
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
      policy: POLICY,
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
        {
          id: 1,
          status: 'succeeded',
          rowsDone: 64_120,
          rowsTotal: 64_120,
          batchSize: 1000,
          attempts: 1,
          throttleReason: null,
          lastError: null,
          startedAt: '2026-11-25T09:31:00.000Z',
          finishedAt: '2026-11-25T09:48:12.000Z',
        },
      ],
      checks: [
        {
          kind: 'full_diff',
          direction: 'reverse',
          name: null,
          rowsCompared: 64_120,
          mismatches: 0,
          sampleKeys: [],
          ranAt: '2026-12-01T06:00:00.000Z',
        },
        {
          kind: 'full_diff',
          direction: 'forward',
          name: null,
          rowsCompared: 64_120,
          mismatches: 0,
          sampleKeys: [],
          ranAt: '2026-11-27T08:00:00.000Z',
        },
      ],
      events: history('soaking', 'chidi@example.com', 22),
      auditValid: true,
    },
    {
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
      policy: POLICY,
      ramp: [1, 10, 50, 100],
      facts: { ...DONE, jobs: { total: 1, succeeded: 0 }, rowsRemaining: 187_300 },
      jobs: [
        {
          id: 1,
          status: 'failed',
          rowsDone: 41_500,
          rowsTotal: 228_800,
          batchSize: 500,
          attempts: 5,
          throttleReason: null,
          lastError: 'PG::LockNotAvailable: canceling statement due to lock timeout',
          startedAt: '2026-11-28T09:31:00.000Z',
          finishedAt: null,
        },
      ],
      checks: [],
      events: [
        ...history('backfilling', 'dalia@example.com', 25),
        event(
          'fail',
          'backfilling',
          'backfilling',
          'benchdog-migrate',
          '2026-11-28T10:04:31.000Z',
          'The backfill job failed 5 times',
          { toStatus: 'failed' },
        ),
      ],
      auditValid: true,
    },
  ]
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
    gates: next
      ? GATES[next as keyof typeof GATES].map(name => ({
          name,
          open: gateOpen(name, facts(m), m.policy),
        }))
      : [],
    needsApproval: next !== null && APPROVAL.includes(next),
    pendingRequest: request && {
      by: request.actorId,
      to: request.toPhase,
      at: request.at,
      reason: request.reason,
    },
    backfill: job
      ? {
          status: job.status,
          rowsDone: job.rowsDone,
          rowsTotal: job.rowsTotal,
          throttleReason: job.throttleReason,
        }
      : null,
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

/** Does an action on a migration, as `Control` of the runtimes does. It throws a `Problem`. */
function act(m: DemoMigration, input: MigrationActionInput, user: string, now: string) {
  const actor = { kind: 'person' as const, id: user }
  const reason = input.reason
  const note = (action: string, to: Phase, rest: Partial<MigrationEvent> = {}) =>
    m.events.push({
      ...event(action, m.phase, to, user, now, reason),
      fromStatus: m.status,
      toStatus: m.status,
      ...rest,
    })
  /** Asks the phase machine, then writes the new state and its event. */
  const commit = (
    action: 'advance' | 'retreat' | 'rollback' | 'pause' | 'resume' | 'retry',
    request: { to?: Phase; actorId?: string; approvedBy?: string } = {},
  ) => {
    const by = request.actorId ?? user
    const result = transition(
      m,
      {
        action,
        actor: { ...actor, id: by },
        ...(request.to ? { to: request.to } : {}),
        ...(request.approvedBy ? { approval: { by: request.approvedBy } } : {}),
        facts: facts(m, input.attest),
      },
      m.policy,
    )
    if (!result.ok) throw refused(result.code, result.missing)
    note(action, result.phase, {
      actorId: by,
      toStatus: result.status,
      approvedBy: request.approvedBy ?? null,
    })
    const moved = result.phase !== m.phase
    m.status = result.status
    if (!moved) return
    m.phase = result.phase
    m.phaseEnteredAt = now
    if (result.phase === 'cut_over' && action === 'advance') m.readPercent = 100
    if (result.phase === 'verifying' || result.phase === 'reads_ramping') {
      m.readPercent = 0
      m.facts = { ...m.facts, shadow: { compared: 0, mismatches: 0 } }
    }
    if (result.phase === 'soaking') m.facts = { ...m.facts, soakHoursElapsed: 0 }
  }
  const next = terminal(m.phase) ? null : nextPhase(m.phase)

  switch (input.action) {
    case 'advance':
      return commit('advance', next ? { to: next } : {})
    case 'retreat':
      return commit('retreat', input.to ? { to: input.to } : {})
    case 'rollback':
    case 'pause':
    case 'resume':
      return commit(input.action)
    case 'retry':
      commit('retry')
      m.jobs = m.jobs.map(job =>
        job.status === 'failed' ? { ...job, status: 'pending', attempts: 0 } : job,
      )
      return
    case 'ramp': {
      if (m.phase !== 'reads_ramping' || m.status !== 'active') throw refused('not_ramping')
      const percent = input.percent
      if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 0 || percent > 100)
        throw new Problem(422, 'INVALID', 'The percent must be a whole number from 0 to 100.')
      note('ramp', m.phase)
      m.readPercent = percent
      return
    }
    case 'request':
      if (next === null) throw refused('terminal')
      if (!APPROVAL.includes(next)) throw refused('no_approval_needed')
      if (m.status !== 'active') throw refused('not_active')
      return note('request', next)
    case 'withdraw': {
      const pending = pendingRequest(m)
      if (!pending) throw refused('no_request')
      return note('withdraw', pending.toPhase)
    }
    case 'approve': {
      const pending = pendingRequest(m)
      if (!pending) throw refused('no_request')
      return commit('advance', { to: pending.toPhase, actorId: pending.actorId, approvedBy: user })
    }
    case 'verify': {
      const reverse = input.direction === 'reverse'
      const rows = m.jobs.at(-1)?.rowsTotal ?? 0
      m.checks.unshift({
        kind: 'full_diff',
        direction: reverse ? 'reverse' : 'forward',
        name: null,
        rowsCompared: rows,
        mismatches: 0,
        sampleKeys: [],
        ranAt: now,
      })
      m.facts = reverse
        ? { ...m.facts, reverseVerifyRunning: true, reverseMismatches: 0 }
        : { ...m.facts, invariantsPassed: true, offlineMismatches: 0, fullDiffPassed: true }
      return
    }
    case 'backfill': {
      const job = m.jobs.at(-1)
      if (job && job.status !== 'succeeded')
        m.jobs = [...m.jobs.slice(0, -1), { ...job, status: 'running', startedAt: now }]
      return
    }
  }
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
  const need = (wanted: Role) => {
    const role = options.role()
    if (role === null || RANK[role] < RANK[wanted])
      throw new Problem(403, 'FORBIDDEN', `This needs the ${wanted} role`)
  }
  const find = (id: string) => {
    const found = options.migrations.find(m => m.id === decodeURIComponent(id))
    if (!found) throw new Problem(404, 'NOT_FOUND', `No migration "${id}"`)
    return found
  }
  return async request => {
    const { pathname } = new URL(request.url)
    if (!pathname.startsWith(`${options.basePath}/`)) return null
    const path = pathname.slice(options.basePath.length).replace(/\/$/, '')
    try {
      const user = options.user()
      if (user === null) throw new Problem(401, 'UNAUTHENTICATED', 'Sign in first')
      const one = /^\/migrations\/([^/]+)(\/actions)?$/.exec(path)
      if (request.method === 'GET' && path === '/migrations') {
        need('viewer')
        return json({ migrations: options.migrations.map(summary) })
      }
      if (request.method === 'GET' && one && !one[2]) {
        need('viewer')
        return json(detail(find(one[1]!), options.role()))
      }
      if (request.method === 'POST' && one?.[2]) {
        const migration = find(one[1]!)
        const input = (await request.json()) as MigrationActionInput
        if (!ACTIONS.includes(input.action))
          throw new Problem(422, 'INVALID', `"action" is one of: ${ACTIONS.join(', ')}`)
        need(input.action === 'approve' ? 'approver' : 'editor')
        if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 1000)
          throw new Problem(422, 'INVALID', 'A reason (1 to 1000 characters) is required')
        act(migration, input, user, new Date().toISOString())
        return json(detail(migration, options.role()))
      }
      throw new Problem(404, 'NOT_FOUND', `No route for ${request.method} ${path}`)
    } catch (e) {
      if (e instanceof Problem) return problem(e)
      throw e
    }
  }
}
