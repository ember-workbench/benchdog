/** The phases of a migration, in order. `rolled_back` is the second end state. */
export const PHASES = [
  'planned',
  'expanded',
  'dual_writing',
  'backfilling',
  'backfilled',
  'verifying',
  'reads_ramping',
  'cut_over',
  'soaking',
  'cleanup_merged',
  'contracted',
  'closed',
] as const

export type ForwardPhase = (typeof PHASES)[number]
export type Phase = ForwardPhase | 'rolled_back'

export const STATUSES = ['active', 'paused', 'failed'] as const
export type Status = (typeof STATUSES)[number]

export type Shape = 'same_table' | 'move_field' | 'table_rewrite' | 'cross_store'
export type StoreName = 'postgres' | 'mysql' | 'sqlite' | 'redis' | 'salesforce'
export type MigratorName =
  'rails' | 'django' | 'prisma' | 'drizzle' | 'kysely' | 'alembic' | 'sql' | 'salesforce'
export type Throttle =
  'replication_lag' | 'lock_waits' | 'load' | 'observe_guard' | 'api_allocation' | 'fixed'

/** A transform is the name of a hook in the host code, or one expression for each column. */
export type Transform = { hook: string } | { columns: Record<string, string> }

export interface TargetColumn {
  name: string
  type: string
  nullable?: boolean
  limit?: number
  precision?: number
  scale?: number
}

export interface CompareRules {
  trim?: boolean
  emptyIsNull?: boolean
  caseInsensitive?: boolean
  numericStrings?: boolean
  numericScale?: number
  timestampPrecision?: 's' | 'ms' | 'us'
}

/** A plan that `spec/schema/migrate/plan.schema.json` accepts. */
export interface Plan {
  id: string
  spec: 1
  shape: Shape
  adapter: { migrator: MigratorName; store: StoreName }
  source: { store?: StoreName; table: string; columns: string[]; key?: string }
  target: {
    store?: StoreName
    table: string
    columns: TargetColumn[]
    key?: string
    joinKey?: string
  }
  transform: { forward: Transform; reverse: Transform }
  sync?: { mode?: 'app' | 'trigger'; bulkGuard?: 'patch' | 'lint' | 'off'; triggerNet?: boolean }
  backfill?: {
    batch?: number
    minBatch?: number
    maxBatch?: number
    targetBatchMs?: number
    sleepMs?: number
    backoffMs?: number
    runner?: 'sidekiq' | 'celery' | 'bullmq' | 'cli'
    throttle?: Throttle[]
    limits?: Partial<BackfillLimits>
  }
  verify?: {
    invariants?: string[]
    fullDiff?: boolean
    shadowReads?: { ramp?: number[]; minSamples?: number }
    mismatchBudget?: { offline?: number; shadowRate?: number }
    soakHours?: number
    compare?: CompareRules
  }
  flag: string
  owner: string
  deadline?: string
}

export interface BackfillLimits {
  replicationLagMs: number
  lockWaits: number
  load: number
  apiRemaining: number
}

export interface BackfillConfig {
  batch: number
  minBatch: number
  maxBatch: number
  targetBatchMs: number
  sleepMs: number
  backoffMs: number
  throttle: Throttle[]
  limits: BackfillLimits
}

/** What the gates of the phase machine ask for. It comes from the `verify` section of a plan. */
export interface VerifyPolicy {
  fullDiff: boolean
  shadowReads: boolean
  minSamples: number
  offlineBudget: number
  shadowRate: number
  soakHours: number
}

export interface Actor {
  kind: 'person' | 'automation'
  id: string
}

/** The facts that the gates read. A fact that is not there closes its gate. */
export interface Facts {
  expandApplied?: boolean | null
  writers?: { registered: number; ready: number } | null
  oldBuildsDrained?: boolean | null
  jobs?: { total: number; succeeded: number } | null
  rowsRemaining?: number | null
  invariantsPassed?: boolean | null
  offlineMismatches?: number | null
  fullDiffPassed?: boolean | null
  shadow?: { compared: number; mismatches: number } | null
  readPercent?: number | null
  reverseVerifyRunning?: boolean | null
  soakHoursElapsed?: number | null
  reverseMismatches?: number | null
  referenceCount?: number | null
  cleanupDeployed?: boolean | null
  dropApplied?: boolean | null
  flagArchived?: boolean | null
  scaffoldingRemoved?: boolean | null
}

export type Action = 'advance' | 'retreat' | 'rollback' | 'pause' | 'resume' | 'fail' | 'retry'

export interface MigrationState {
  phase: Phase
  status: Status
}

export interface TransitionRequest {
  action: Action
  to?: Phase
  actor: Actor
  approval?: { by: string } | null
  facts?: Facts | null
}

export type TransitionCode =
  | 'unknown_phase'
  | 'unknown_action'
  | 'terminal'
  | 'not_next'
  | 'not_active'
  | 'person_required'
  | 'gate_failed'
  | 'approval_required'
  | 'self_approval'
  | 'no_edge'
  | 'bad_status'

export type TransitionResult =
  { ok: true; phase: Phase; status: Status } | { ok: false; code: TransitionCode; missing?: Gate[] }

export type Gate =
  | 'expand_applied'
  | 'writers_ready'
  | 'old_builds_drained'
  | 'jobs_succeeded'
  | 'backfill_finalized'
  | 'invariants_passed'
  | 'offline_mismatches'
  | 'full_diff_passed'
  | 'shadow_mismatches'
  | 'reads_at_100'
  | 'reverse_verify_running'
  | 'soak_elapsed'
  | 'reverse_mismatches'
  | 'reference_scan_clean'
  | 'cleanup_deployed'
  | 'drop_applied'
  | 'flag_archived'
  | 'scaffolding_removed'

export type ReadMode = 'old' | 'shadow' | 'new'

/** What the app does in a phase. */
export interface Behaviour {
  /** The fields that a write goes to. */
  write: 'old' | 'both' | 'new'
  /** The side that the other side is computed from. */
  authority: 'old' | 'new'
  read: ReadMode
  /** True when the backfill runner can run a batch. */
  backfill: boolean
}

export interface Capabilities {
  transactionalDdl: boolean
  triggerSync: boolean
  serverSideTransform: boolean
  partialBatchSuccess: boolean
  asyncApply: boolean
  softDeleteWindowDays: number
  throttle: Throttle[]
}

export type PlanCode =
  | 'shape_table'
  | 'shape_store'
  | 'join_key'
  | 'column_collision'
  | 'column_duplicate'
  | 'forward_columns'
  | 'reverse_columns'
  | 'hook_trigger'
  | 'trigger_unsupported'
  | 'ramp_order'
  | 'batch_bounds'
  | 'throttle_unsupported'

export interface BackfillSignals {
  observeGuard?: 'ok' | 'harm' | null
  replicationLagMs?: number | null
  lockWaits?: number | null
  load?: number | null
  apiRemaining?: number | null
  lastBatchMs?: number | null
}

export type BatchDecision =
  | { action: 'run'; batchSize: number; sleepMs: number }
  | { action: 'wait'; reason: Throttle; sleepMs: number }
  | { action: 'pause'; reason: Throttle }
