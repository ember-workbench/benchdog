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

/** The facts of a plan that its rules read. */
interface PlanFacts {
  plan: Plan
  from: StoreName
  cross: boolean
  targetNames: string[]
  trigger: boolean
  config: BackfillConfig
}

const twoTables = (plan: Plan): boolean =>
  plan.shape === 'move_field' || plan.shape === 'table_rewrite'

function shapeTableBroken({ plan }: PlanFacts): boolean {
  const sameTable = plan.source.table === plan.target.table
  if (plan.shape === 'same_table') return !sameTable
  return twoTables(plan) && sameTable
}

function rampBroken({ plan }: PlanFacts): boolean {
  const ramp = plan.verify?.shadowReads?.ramp
  if (ramp === undefined) return false
  const ascending = ramp.every((step, index) => index === 0 || step > (ramp[index - 1] ?? 0))
  return !ascending || ramp[ramp.length - 1] !== 100
}

/** True when a transform with columns does not name exactly the columns of the other side. */
const columnsBroken = (transform: Transform, names: readonly string[]): boolean =>
  !isHook(transform) && !sameSet(Object.keys(transform.columns), names)

const hasHook = ({ plan }: PlanFacts): boolean =>
  isHook(plan.transform.forward) || isHook(plan.transform.reverse)

/** The rules, in the order of their codes in the result. */
const PLAN_RULES: [PlanCode, (facts: PlanFacts) => boolean][] = [
  ['shape_table', shapeTableBroken],
  ['shape_store', f => f.cross === (f.from === targetStore(f.plan))],
  ['join_key', f => f.plan.shape === 'move_field' && f.plan.target.joinKey === undefined],
  [
    'column_collision',
    f =>
      f.plan.shape === 'same_table' && f.targetNames.some(n => f.plan.source.columns.includes(n)),
  ],
  ['column_duplicate', f => new Set(f.targetNames).size !== f.targetNames.length],
  ['forward_columns', f => columnsBroken(f.plan.transform.forward, [...new Set(f.targetNames)])],
  ['reverse_columns', f => columnsBroken(f.plan.transform.reverse, f.plan.source.columns)],
  ['hook_trigger', f => f.trigger && hasHook(f)],
  ['trigger_unsupported', f => f.trigger && (f.cross || !CAPABILITIES[f.from].triggerSync)],
  ['ramp_order', rampBroken],
  ['batch_bounds', f => f.config.minBatch > f.config.batch || f.config.batch > f.config.maxBatch],
  [
    'throttle_unsupported',
    f => f.config.throttle.some(name => !CAPABILITIES[f.from].throttle.includes(name)),
  ],
]

/**
 * The rules that the JSON Schema cannot state. The input is a plan that the schema accepts.
 * The result is the codes of the rules that the plan breaks, in a fixed order.
 */
export function validatePlan(plan: Plan): PlanCode[] {
  const facts: PlanFacts = {
    plan,
    from: sourceStore(plan),
    cross: plan.shape === 'cross_store',
    targetNames: plan.target.columns.map(column => column.name),
    trigger: plan.sync?.mode === 'trigger' || plan.sync?.triggerNet === true,
    config: backfillConfig(plan),
  }
  return PLAN_RULES.filter(([, broken]) => broken(facts)).map(([code]) => code)
}

/** The backfill settings of a plan, with the defaults. */
export function backfillConfig(plan: Plan): BackfillConfig {
  const b = plan.backfill ?? {}
  const batch = b.batch ?? 1000
  return {
    batch,
    minBatch: b.minBatch ?? Math.min(100, batch),
    maxBatch: b.maxBatch ?? Math.max(10000, batch),
    targetBatchMs: b.targetBatchMs ?? 1000,
    sleepMs: b.sleepMs ?? 100,
    backoffMs: b.backoffMs ?? 5000,
    throttle: b.throttle ?? ['fixed'],
    limits: limitsConfig(b.limits),
  }
}

/** The limits of a backfill, with the defaults. */
function limitsConfig(limits: Partial<BackfillLimits> | undefined): BackfillConfig['limits'] {
  return {
    replicationLagMs: limits?.replicationLagMs ?? 5000,
    lockWaits: limits?.lockWaits ?? 0,
    load: limits?.load ?? 0.8,
    apiRemaining: limits?.apiRemaining ?? 0.2,
  }
}

/** What the gates ask for, from the `verify` section of a plan. The defaults are the safe ones. */
export function verifyPolicy(plan: Plan): VerifyPolicy {
  const v = plan.verify ?? {}
  const shadowReads = v.shadowReads !== undefined
  return {
    fullDiff: v.fullDiff ?? false,
    shadowReads,
    minSamples: v.shadowReads?.minSamples ?? (shadowReads ? 1000 : 0),
    offlineBudget: v.mismatchBudget?.offline ?? 0,
    shadowRate: v.mismatchBudget?.shadowRate ?? 0,
    soakHours: v.soakHours ?? 24,
  }
}
