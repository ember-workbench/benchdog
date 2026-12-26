import type { FlagSet, Guard, MetricSample } from '@benchdog-ts/core'

import { flagOf } from './flags.js'

/** The most samples in one `POST /metrics`. */
export const MAX_SAMPLES = 500

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/
const METRIC = /^[a-z0-9][a-z0-9._-]{0,63}$/

const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0
const amount = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0

const variationsOf = (set: FlagSet, key: string): string[] | null => {
  const flag = flagOf(set, key)
  return flag ? (flag.variations ?? [{ key: 'off' }, { key: 'on' }]).map(v => v.key) : null
}

/** The problem of one sample, or `null`. `i` is its place in the list. */
const sampleProblem = (s: Partial<MetricSample>, i: number, set: FlagSet): string | null => {
  const variations = typeof s.flag === 'string' ? variationsOf(set, s.flag) : null
  if (!variations) return `samples/${i}: no flag "${String(s.flag)}"`
  if (!variations.includes(s.variation as string))
    return `samples/${i}: the flag "${s.flag}" has no variation "${String(s.variation)}"`
  if (typeof s.metric !== 'string' || !METRIC.test(s.metric))
    return `samples/${i}: the metric must be 1 to 64 lowercase letters, digits, ".", "_" and "-"`
  if (!count(s.count) || !amount(s.sum))
    return `samples/${i}: "count" must be a whole number and "sum" a number, of 0 or more`
  return null
}

/**
 * Checks the samples of `POST /metrics` and stamps each with `at`. The flag and the variation
 * must exist, so a sender cannot fill the store with names. Gives the problem, or the samples.
 */
export function readSamples(
  value: unknown,
  set: FlagSet,
  at: string,
): { problem: string } | { samples: MetricSample[] } {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SAMPLES)
    return { problem: `"samples" must be a list of 1 to ${MAX_SAMPLES} samples` }
  const samples: MetricSample[] = []
  for (const [i, raw] of value.entries()) {
    const s = (raw ?? {}) as Partial<MetricSample>
    const problem = sampleProblem(s, i, set)
    if (problem) return { problem }
    samples.push({
      flag: s.flag!,
      variation: s.variation!,
      metric: s.metric!,
      count: s.count!,
      sum: s.sum!,
      at,
    })
  }
  return { samples }
}

/** The problem of the flag of a guard and of its control variation, or `null`. */
const guardFlagProblem = (g: Partial<Guard>, set: FlagSet): string | null => {
  const variations = typeof g.flag === 'string' ? variationsOf(set, g.flag) : null
  if (!variations) return `No flag "${String(g.flag)}"`
  if (!variations.includes(g.control as string))
    return `The flag "${g.flag}" has no variation "${String(g.control)}"`
  // A halt serves the control: only the off variation gives an exposure of 0.
  const off = flagOf(set, g.flag as string)!.offVariation ?? 'off'
  return g.control === off ? null : `The control must be the off variation "${off}" of the flag`
}

/** The problem of the metric and of the largest increase of a guard, or `null`. */
const guardMetricProblem = (g: Partial<Guard>): string | null => {
  if (typeof g.metric !== 'string' || !METRIC.test(g.metric))
    return 'The metric must be 1 to 64 lowercase letters, digits, ".", "_" and "-"'
  return amount(g.maxIncrease) ? null : '"maxIncrease" must be a number of 0 or more'
}

/** The problem of the count, the window and the action of a guard, or `null`. */
const guardWindowProblem = (g: Partial<Guard>): string | null => {
  if (!Number.isSafeInteger(g.minCount) || g.minCount! < 1)
    return '"minCount" must be a whole number of 1 or more'
  if (!Number.isInteger(g.windowMinutes) || g.windowMinutes! < 1 || g.windowMinutes! > 1440)
    return '"windowMinutes" must be a whole number from 1 to 1440'
  return g.action === 'halt' || g.action === 'rollback' ? null : '"action" must be halt or rollback'
}

/** Checks a guard of `PUT /environments/:env/guards/:id`. Gives the problem, or `null`. */
export function guardProblem(value: unknown, id: string, set: FlagSet): string | null {
  const g = (value ?? {}) as Partial<Guard>
  if (!ID.test(id)) return 'The id must be 1 to 64 lowercase letters, digits, _ and -'
  if (g.id !== id) return `The body id "${String(g.id)}" is not the path id "${id}"`
  return guardFlagProblem(g, set) ?? guardMetricProblem(g) ?? guardWindowProblem(g)
}

/** The guard with only its known fields, as the store keeps it. */
export const storedGuard = (g: Guard): Guard => ({
  id: g.id,
  flag: g.flag,
  metric: g.metric,
  control: g.control,
  maxIncrease: g.maxIncrease,
  minCount: g.minCount,
  windowMinutes: g.windowMinutes,
  action: g.action,
})
