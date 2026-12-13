import { CAPABILITIES } from './capabilities.js'
import type { BackfillConfig, Plan, PlanCode, StoreName, Transform, VerifyPolicy } from './types.js'

const isHook = (transform: Transform): transform is { hook: string } => 'hook' in transform

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every(item => b.includes(item))

/** The store that the plan reads from. */
export const sourceStore = (plan: Plan): StoreName => plan.source.store ?? plan.adapter.store

/** The store that the plan writes to. */
export const targetStore = (plan: Plan): StoreName => plan.target.store ?? plan.adapter.store

/**
 * The rules that the JSON Schema cannot state. The input is a plan that the schema accepts.
 * The result is the codes of the rules that the plan breaks, in a fixed order.
 */
export function validatePlan(plan: Plan): PlanCode[] {
  const codes: PlanCode[] = []
  const from = sourceStore(plan)
  const to = targetStore(plan)
  const cross = plan.shape === 'cross_store'
  const targetNames = plan.target.columns.map(column => column.name)
  const { forward, reverse } = plan.transform
  const trigger = plan.sync?.mode === 'trigger' || plan.sync?.triggerNet === true

  const sameTable = plan.source.table === plan.target.table
  if (plan.shape === 'same_table' && !sameTable) codes.push('shape_table')
  if ((plan.shape === 'move_field' || plan.shape === 'table_rewrite') && sameTable) {
    codes.push('shape_table')
  }
  if (cross === (from === to)) codes.push('shape_store')
  if (plan.shape === 'move_field' && plan.target.joinKey === undefined) codes.push('join_key')
  if (plan.shape === 'same_table' && targetNames.some(name => plan.source.columns.includes(name))) {
    codes.push('column_collision')
  }
  if (new Set(targetNames).size !== targetNames.length) codes.push('column_duplicate')
  if (!isHook(forward) && !sameSet(Object.keys(forward.columns), [...new Set(targetNames)])) {
    codes.push('forward_columns')
  }
  if (!isHook(reverse) && !sameSet(Object.keys(reverse.columns), plan.source.columns)) {
    codes.push('reverse_columns')
  }
  if (trigger && (isHook(forward) || isHook(reverse))) codes.push('hook_trigger')
  if (trigger && (cross || !CAPABILITIES[from].triggerSync)) codes.push('trigger_unsupported')

  const ramp = plan.verify?.shadowReads?.ramp
  if (ramp !== undefined) {
    const ascending = ramp.every((step, index) => index === 0 || step > (ramp[index - 1] ?? 0))
    if (!ascending || ramp[ramp.length - 1] !== 100) codes.push('ramp_order')
  }
  const config = backfillConfig(plan)
  if (config.minBatch > config.batch || config.batch > config.maxBatch) codes.push('batch_bounds')
  if (config.throttle.some(name => !CAPABILITIES[from].throttle.includes(name))) {
    codes.push('throttle_unsupported')
  }
  return codes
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
    limits: {
      replicationLagMs: b.limits?.replicationLagMs ?? 5000,
      lockWaits: b.limits?.lockWaits ?? 0,
      load: b.limits?.load ?? 0.8,
      apiRemaining: b.limits?.apiRemaining ?? 0.2,
    },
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
