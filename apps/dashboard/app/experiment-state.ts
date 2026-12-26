import type { Experiment, Metric } from '@benchdog-ts/core'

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

/**
 * A value of a metric with its unit. A `conversion` is a share of the actors: a mean shows in
 * percent, and a difference of two means in percentage points. A `count` and a `sum` are a mean
 * for each actor.
 */
export const meanText = (n: number, { aggregate }: Pick<Metric, 'aggregate'>) =>
  aggregate === 'conversion' ? `${(n * 100).toFixed(2)}%` : n.toFixed(2)

/** The unit of a difference of two means: `points` (of a percentage) or `per actor`. */
export const unitOf = ({ aggregate }: Pick<Metric, 'aggregate'>) =>
  aggregate === 'conversion' ? 'points' : 'per actor'

/** A difference of two means, with its unit: `5.10 per actor` or `2.50 points`. */
export const differenceText = (n: number, metric: Pick<Metric, 'aggregate'>) =>
  `${(metric.aggregate === 'conversion' ? n * 100 : n).toFixed(2)} ${unitOf(metric)}`

/** The smallest effect that matters, with its unit. It keeps each digit that the user typed. */
export const minimumText = ({
  minimumEffect: n,
  primary,
}: Pick<Experiment, 'minimumEffect' | 'primary'>) =>
  `${Number((primary.aggregate === 'conversion' ? n * 100 : n).toPrecision(12))} ${unitOf(primary)}`

/** The effect with its sign, 2 decimals and its unit, as the results grid shows it. */
export const signed = (n: number, metric: Pick<Metric, 'aggregate'>) =>
  `${n > 0 ? '+' : ''}${differenceText(n, metric)}`

/** The metrics of an experiment, by id: a result names its metric by id only. */
export const metricsOf = (e: Experiment) =>
  new Map([e.primary, ...e.guardrails].map(m => [m.id, m]))

/**
 * "Lift so far" (the console workspace PRD, WI-13): the effect of the primary metric, or `—`
 * when there are no results or too few units. The effect is a difference of means (CUPED), not a
 * relative change, so its unit is `per actor` or `points`, not a percentage.
 */
export function liftOf(
  results: ExperimentResults | undefined,
  primary: Pick<Metric, 'aggregate' | 'direction'>,
): string {
  const c = primaryOf(results, primary.direction)
  return c?.ready ? signed(c.effect, primary) : '—'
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
