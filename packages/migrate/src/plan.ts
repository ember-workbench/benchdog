import { CAPABILITIES } from './capabilities.js'
import type {
  BackfillConfig,
  BackfillLimits,
  Plan,
  PlanCode,
  StoreName,
  Transform,
  VerifyPolicy,
} from './types.js'

const isHook = (transform: Transform): transform is { hook: string } => 'hook' in transform

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every(item => b.includes(item))

/** The store that the plan reads from. */
export const sourceStore = (plan: Plan): StoreName => plan.source.store ?? plan.adapter.store

/** The store that the plan writes to. */
export const targetStore = (plan: Plan): StoreName => plan.target.store ?? plan.adapter.store

/** What the rules read of a plan. */
interface Parts {
  plan: Plan
  from: StoreName
  to: StoreName
  cross: boolean
  sameTable: boolean
  sources: readonly string[]
  targets: readonly string[]
  /** True when the plan makes sync triggers. */
  trigger: boolean
  config: BackfillConfig
}

const partsOf = (plan: Plan): Parts => ({
  plan,
  from: sourceStore(plan),
  to: targetStore(plan),
  cross: plan.shape === 'cross_store',
  sameTable: plan.source.table === plan.target.table,
  sources: plan.source.columns,
  targets: plan.target.columns.map(column => column.name),
  trigger: plan.sync?.mode === 'trigger' || plan.sync?.triggerNet === true,
  config: backfillConfig(plan),
})

/** True when a transform with expressions does not have one for each column. */
const columnsDiffer = (transform: Transform, columns: readonly string[]): boolean =>
  !isHook(transform) && !sameSet(Object.keys(transform.columns), columns)

/** True when the ramp of the shadow reads does not go up, or does not end at 100. */
function rampIsWrong({ plan }: Parts): boolean {
  const ramp = plan.verify?.shadowReads?.ramp
  if (ramp === undefined) return false
  const ascending = ramp.every((step, index) => index === 0 || step > (ramp[index - 1] ?? 0))
  return !ascending || ramp[ramp.length - 1] !== 100
}

/** Each rule: its code, and true when the plan breaks it. The result has this order. */
const RULES: readonly (readonly [PlanCode, (parts: Parts) => boolean])[] = [
  // A same-table plan has one table. A cross-store plan can have one name in its two stores.
  [
    'shape_table',
    ({ plan, sameTable, cross }) => !cross && (plan.shape === 'same_table') !== sameTable,
  ],
  ['shape_store', ({ cross, from, to }) => cross === (from === to)],
  ['join_key', ({ plan }) => plan.shape === 'move_field' && plan.target.joinKey === undefined],
  [
    'column_collision',
    ({ plan, sources, targets }) =>
      plan.shape === 'same_table' && targets.some(name => sources.includes(name)),
  ],
  ['column_duplicate', ({ targets }) => new Set(targets).size !== targets.length],
  [
    'forward_columns',
    ({ plan, targets }) => columnsDiffer(plan.transform.forward, [...new Set(targets)]),
  ],
  ['reverse_columns', ({ plan, sources }) => columnsDiffer(plan.transform.reverse, sources)],
  [
    'hook_trigger',
    ({ plan: { transform }, trigger }) =>
      trigger && (isHook(transform.forward) || isHook(transform.reverse)),
  ],
  [
    'trigger_unsupported',
    ({ trigger, cross, from }) => trigger && (cross || !CAPABILITIES[from].triggerSync),
  ],
  ['ramp_order', rampIsWrong],
  [
    'batch_bounds',
    ({ config }) => config.minBatch > config.batch || config.batch > config.maxBatch,
  ],
  [
    'throttle_unsupported',
    ({ config, from }) => config.throttle.some(name => !CAPABILITIES[from].throttle.includes(name)),
  ],
]

/**
 * The rules that the JSON Schema cannot state. The input is a plan that the schema accepts.
 * The result is the codes of the rules that the plan breaks, in a fixed order.
 */
export function validatePlan(plan: Plan): PlanCode[] {
  const parts = partsOf(plan)
  return RULES.filter(([, isBroken]) => isBroken(parts)).map(([code]) => code)
}

type Backfill = NonNullable<Plan['backfill']>

function batchSizes(b: Backfill): Pick<BackfillConfig, 'batch' | 'minBatch' | 'maxBatch'> {
  const batch = b.batch ?? 1000
  return {
    batch,
    minBatch: b.minBatch ?? Math.min(100, batch),
    maxBatch: b.maxBatch ?? Math.max(10000, batch),
  }
}

const backfillLimits = (limits: Partial<BackfillLimits>): BackfillLimits => ({
  replicationLagMs: limits.replicationLagMs ?? 5000,
  lockWaits: limits.lockWaits ?? 0,
  load: limits.load ?? 0.8,
  apiRemaining: limits.apiRemaining ?? 0.2,
})

/** The backfill settings of a plan, with the defaults. */
export function backfillConfig(plan: Plan): BackfillConfig {
  const b = plan.backfill ?? {}
  return {
    ...batchSizes(b),
    targetBatchMs: b.targetBatchMs ?? 1000,
    sleepMs: b.sleepMs ?? 100,
    backoffMs: b.backoffMs ?? 5000,
    throttle: b.throttle ?? ['fixed'],
    limits: backfillLimits(b.limits ?? {}),
  }
}

type ShadowReads = NonNullable<Plan['verify']>['shadowReads']

const shadowPolicy = (reads: ShadowReads): Pick<VerifyPolicy, 'shadowReads' | 'minSamples'> =>
  reads === undefined
    ? { shadowReads: false, minSamples: 0 }
    : { shadowReads: true, minSamples: reads.minSamples ?? 1000 }

/** What the gates ask for, from the `verify` section of a plan. The defaults are the safe ones. */
export function verifyPolicy(plan: Plan): VerifyPolicy {
  const v = plan.verify ?? {}
  return {
    fullDiff: v.fullDiff ?? false,
    ...shadowPolicy(v.shadowReads),
    offlineBudget: v.mismatchBudget?.offline ?? 0,
    shadowRate: v.mismatchBudget?.shadowRate ?? 0,
    soakHours: v.soakHours ?? 24,
  }
}
