import type { AuditEntry } from './audit.js'
import { own } from './own.js'
import type { AuditInput, FlagStore } from './store.js'
import type { Flag, Json, Serve } from './types.js'

/** The share of the fallthrough that is not the off variation, from 0 to 1. */
function fallthroughShare(serve: Serve | undefined, off: string): number {
  if (!serve) return 0
  if ('variation' in serve) return serve.variation === off ? 0 : 1
  const total = serve.rollout.reduce((sum, part) => sum + part.weight, 0)
  const on = serve.rollout.reduce((sum, p) => sum + (p.variation === off ? 0 : p.weight), 0)
  return total > 0 ? on / total : 0
}

/**
 * The share of the actors that get a flag, from 0 to 1. A flag that is off gives 0, and an open
 * boolean gate gives 1. Else the larger of the percentage-of-actors gate and the share of the
 * fallthrough that is not the off variation. Named actors and groups do not count: they are few,
 * and they are often the owners. Kiln reads this value from the `before` and `after` of an entry.
 */
export function exposure(state: Flag | { [key: string]: Json } | null | undefined): number {
  const flag = state as Flag | null | undefined
  if (!flag || flag.enabled === false) return 0
  if (flag.gates?.boolean === true) return 1
  const gate = (flag.gates?.percentageOfActors ?? 0) / 100
  const share = fallthroughShare(flag.fallthrough, flag.offVariation ?? 'off')
  return Math.min(1, Math.max(0, gate, share))
}

/**
 * Writes a flag as one step of a rollout. The entry is `rollout.step` when the change moves the
 * exposure of a flag that exists. Else the store picks the action (`flag.create` or
 * `flag.update`). An action in `audit` stays. Its `before` and `after` give the exposure on each
 * side.
 */
export async function writeRolloutStep(
  store: FlagStore,
  environment: string,
  flag: Flag,
  audit: AuditInput,
): Promise<AuditEntry> {
  const before = own((await store.load(environment)).flags, flag.key)
  const step = before !== undefined && exposure(before) !== exposure(flag)
  const input: AuditInput = step ? { action: 'rollout.step', ...audit } : audit
  return store.write(environment, { kind: 'putFlag', flag }, input)
}
