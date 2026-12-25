import type { Experiment } from '@benchdog-ts/core'

import type { ExperimentResults, ResultComparison } from './services/api.ts'

const DAY = 86_400_000

/** `true` when the comparison is significant in the good direction of the metric. */
const wins = (c: ResultComparison, direction: 'increase' | 'decrease') =>
  c.significant && (direction === 'increase' ? c.effect > 0 : c.effect < 0)

/**
 * The comparison of the primary metric to show for an experiment: the first treatment that wins,
 * else the first treatment. `undefined` when there are no results.
 */
export function primaryOf(
  results: ExperimentResults | undefined,
  direction: 'increase' | 'decrease' = 'increase',
) {
  const comparisons = results?.metrics.find(m => m.role === 'primary')?.comparisons ?? []
  return comparisons.find(c => wins(c, direction)) ?? comparisons[0]
}

/** The effect with its sign and 2 decimals, as the results grid shows it. */
export const signed = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(2)}`

/**
 * "Lift so far" (the console workspace PRD, WI-13): the effect of the primary metric, or `—`
 * when there are no results or too few units. The effect is a difference of means (CUPED), not a
 * percentage, so the list does not show a percentage.
 */
export function liftOf(
  results: ExperimentResults | undefined,
  direction: 'increase' | 'decrease' = 'increase',
): string {
  const c = primaryOf(results, direction)
  return c?.ready ? signed(c.effect) : '—'
}

/**
 * The status badge of an experiment: `Draft`, `Stopped`, `Significant` when a treatment wins on
 * the primary metric, else `Running · day N` from its start.
 */
export function experimentState(
  e: Experiment,
  results: ExperimentResults | undefined,
  now = Date.now(),
): { label: string; tone: string } {
  if (e.status === 'draft') return { label: 'Draft', tone: 'off' }
  if (e.status === 'stopped') return { label: 'Stopped', tone: 'off' }
  const c = primaryOf(results, e.primary.direction)
  if (c && wins(c, e.primary.direction)) return { label: 'Significant', tone: 'on' }
  const day = dayOf(e.startedAt, now)
  return { label: day > 0 ? `Running · day ${day}` : 'Running', tone: 'info' }
}

/** The day of the run, from 1. 0 with no start time, or with one that does not parse. */
function dayOf(startedAt: string | undefined, now: number): number {
  const started = startedAt ? Date.parse(startedAt) : NaN
  return Number.isNaN(started) ? 0 : Math.floor((now - started) / DAY) + 1
}
