import type { Behaviour, Phase, Shape, Status, VerifyPolicy } from './types.js'

/**
 * The admin API of Benchdog Migrate (spec/schema/migrate/admin.schema.json). The runtime of
 * each host serves it at `<benchdog>/api/migrate`. The dashboard uses it.
 *
 *   GET  /migrations               gives { migrations: MigrationSummary[] }
 *   GET  /migrations/:id           gives MigrationDetail
 *   POST /migrations/:id/actions   takes MigrationActionInput, gives MigrationDetail
 *
 * An action that the phase machine refuses gives the status 409 and a MigrationRefusal.
 */
export type MigrationAction =
  | 'advance'
  | 'retreat'
  | 'rollback'
  | 'pause'
  | 'resume'
  | 'retry'
  | 'ramp'
  | 'request'
  | 'withdraw'
  | 'approve'
  | 'verify'
  | 'backfill'

/** The facts that the database does not show. A person gives them. */
export interface MigrationAttest {
  referenceCount?: number
  flagArchived?: boolean
  scaffoldingRemoved?: boolean
}

export interface MigrationActionInput {
  action: MigrationAction
  /** Why. 1 to 1000 characters. */
  reason: string
  /** The phase of a `retreat`. */
  to?: Phase
  /** The percent of a `ramp`: a whole number from 0 to 100. */
  percent?: number
  /** The direction of a `verify`. The default is `forward`. */
  direction?: 'forward' | 'reverse'
  attest?: MigrationAttest
}

export interface MigrationGate {
  name: string
  open: boolean
}

export interface MigrationSummary {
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
  /** The next phase, or null at the end. */
  next: Phase | null
  /** The gates of the next phase. */
  gates: MigrationGate[]
  /** True when the next phase needs the approval of a second person. */
  needsApproval: boolean
  pendingRequest: { by: string; to: Phase; at: string; reason: string | null } | null
  backfill: {
    status: string
    rowsDone: number
    rowsTotal: number | null
    throttleReason: string | null
  } | null
}

export interface MigrationJob {
  id: number
  status: string
  rowsDone: number
  rowsTotal: number | null
  batchSize: number
  attempts: number
  throttleReason: string | null
  lastError: string | null
  startedAt: string | null
  finishedAt: string | null
}

export interface MigrationCheck {
  kind: 'invariant' | 'full_diff'
  direction: 'forward' | 'reverse'
  name: string | null
  rowsCompared: number
  mismatches: number
  sampleKeys: string[]
  ranAt: string
}

export interface MigrationEvent {
  action: string
  fromPhase: Phase | null
  toPhase: Phase
  fromStatus: Status | null
  toStatus: Status
  actorKind: 'person' | 'automation'
  actorId: string
  approvedBy: string | null
  reason: string | null
  at: string
}

export interface MigrationDetail extends MigrationSummary {
  planHash: string
  source: { table: string; columns: string[] }
  target: { table: string; columns: string[] }
  policy: VerifyPolicy
  /** The steps of the read ramp, in percent. */
  ramp: number[]
  /** The facts of the gates (SPEC phases). */
  facts: Record<string, unknown>
  behaviour: Behaviour
  /** The phases that a retreat can go to from here. */
  retreats: Phase[]
  canRollback: boolean
  jobs: MigrationJob[]
  checks: MigrationCheck[]
  events: MigrationEvent[]
  /** False when an event does not match the hash chain. */
  auditValid: boolean
  permissions: { operate: boolean; approve: boolean }
}

/** The body of a 409: the phase machine refused the action. */
export interface MigrationRefusal {
  status: 409
  code: 'REFUSED'
  title: string
  /** The code of the phase machine, for example `gate_failed` or `approval_required`. */
  refusal: string
  /** The closed gates of a `gate_failed`. */
  missing: string[]
}
