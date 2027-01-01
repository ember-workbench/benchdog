import type { AuditEntry } from './audit.js'
import { own } from './own.js'
import { exposure } from './rollout.js'
import { byCodeUnit } from './text.js'
import type { Flag } from './types.js'

/**
 * One sample of a metric for one variation of a flag. A counter sends the number of units in
 * `count` (for example sessions) and the number of events in `sum` (for example errors). A
 * timing sends the number of timings in `count` and their total in milliseconds in `sum`. The
 * mean, `sum / count`, is the value that a guard compares. A sample has no content.
 */
export interface MetricSample {
  flag: string
  variation: string
  metric: string
  count: number
  sum: number
  /** The ISO time of the sample. */
  at: string
}

/** The count and the sum of one variation in a time range. */
export interface MetricTotal {
  count: number
  sum: number
}

/**
 * A guard of a rollout. It compares the mean of `metric` for each variation of `flag` with the
 * mean of the `control` variation. When a variation is more than `maxIncrease` above the control
 * (0.2 is 20%), the guard halts the rollout or rolls it back one step.
 */
export interface Guard {
  id: string
  flag: string
  metric: string
  control: string
  maxIncrease: number
  /** The guard waits until the control and the variation each have this count. */
  minCount: number
  windowMinutes: number
  action: 'halt' | 'rollback'
}

/** Where metric samples and guards are kept. */
export interface MetricStore {
  record(environment: string, samples: MetricSample[]): Promise<void>
  /** The totals of each variation, for samples with `from <= at < to`. */
  totals(
    environment: string,
    query: { flag: string; metric: string; from: string; to: string },
  ): Promise<Record<string, MetricTotal>>
  guards(environment: string): Promise<Guard[]>
  putGuard(environment: string, guard: Guard): Promise<void>
  /** Gives `false` when there was no guard with this id. */
  deleteGuard(environment: string, id: string): Promise<boolean>
}

/** The start of the minute of an ISO time, as an ISO time. Stores keep one total per minute. */
export const metricMinute = (at: string): string =>
  new Date(Math.floor(Date.parse(at) / 60_000) * 60_000).toISOString()

/** A test for the samples of one flag and metric, with `from <= at < to`. */
function sampleFilter(query: {
  flag: string
  metric: string
  from: string
  to: string
}): (sample: MetricSample) => boolean {
  const from = Date.parse(query.from) || 0
  const to = Date.parse(query.to)
  return ({ flag, metric, at }) => {
    const time = Date.parse(at)
    return flag === query.flag && metric === query.metric && time >= from && time < to
  }
}

/** Metric samples and guards in memory, for tests and single-process apps. */
export class MemoryMetricStore implements MetricStore {
  // shortcut: no retention, the totals grow by one row each minute; use the Kysely store in production.
  readonly #totals = new Map<string, Map<string, MetricTotal & MetricSample>>()
  readonly #guards = new Map<string, Map<string, Guard>>()

  async record(environment: string, samples: MetricSample[]) {
    const env = this.#totals.get(environment) ?? new Map<string, MetricTotal & MetricSample>()
    for (const s of samples) {
      const at = metricMinute(s.at)
      const key = [s.flag, s.metric, s.variation, at].join('\0')
      const old = env.get(key)
      env.set(key, { ...s, at, count: (old?.count ?? 0) + s.count, sum: (old?.sum ?? 0) + s.sum })
    }
    this.#totals.set(environment, env)
  }

  async totals(
    environment: string,
    query: { flag: string; metric: string; from: string; to: string },
  ) {
    const isWanted = sampleFilter(query)
    const result: Record<string, MetricTotal> = {}
    for (const t of this.#totals.get(environment)?.values() ?? []) {
      if (!isWanted(t)) continue
      const old = own(result, t.variation) ?? { count: 0, sum: 0 }
      result[t.variation] = { count: old.count + t.count, sum: old.sum + t.sum }
    }
    return result
  }

  async guards(environment: string) {
    return [...(this.#guards.get(environment)?.values() ?? [])].map(g => ({ ...g }))
  }

  async putGuard(environment: string, guard: Guard) {
    const env = this.#guards.get(environment) ?? new Map<string, Guard>()
    env.set(guard.id, { ...guard })
    this.#guards.set(environment, env)
  }

  async deleteGuard(environment: string, id: string) {
    return this.#guards.get(environment)?.delete(id) ?? false
  }
}

/** The state of a guard: `waiting` until each side has `minCount`. */
export interface GuardHealth {
  state: 'ok' | 'breach' | 'waiting'
  control: { variation: string; count: number; mean: number | null }
  variations: { variation: string; count: number; mean: number | null; breach: boolean }[]
}

const mean = (t: MetricTotal | undefined) => (t && t.count > 0 ? t.sum / t.count : null)

/** Compares each variation with the control of a guard. */
export function checkGuard(guard: Guard, totals: Record<string, MetricTotal>): GuardHealth {
  const control = own(totals, guard.control)
  const controlMean = mean(control)
  const ready = (t: MetricTotal | undefined) => (t?.count ?? 0) >= guard.minCount
  const limit = (controlMean ?? 0) * (1 + guard.maxIncrease)
  const variations = Object.entries(totals)
    .filter(([variation]) => variation !== guard.control)
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([variation, t]) => ({
      variation,
      count: t.count,
      mean: mean(t),
      breach: ready(control) && ready(t) && mean(t)! > limit,
    }))
  const someReady = ready(control) && variations.some(v => v.count >= guard.minCount)
  return {
    state: variations.some(v => v.breach) ? 'breach' : someReady ? 'ok' : 'waiting',
    control: { variation: guard.control, count: control?.count ?? 0, mean: controlMean },
    variations,
  }
}

/**
 * The flag at an exposure of 0: the rollout gates go, and the fallthrough serves the control.
 * The flag stays on, so the named actors, groups and rules still get it. This is not a kill.
 */
export function haltedFlag(flag: Flag, control: string): Flag {
  const {
    boolean: _boolean,
    percentageOfActors: _actors,
    percentageOfTime: _time,
    ...gates
  } = flag.gates ?? {}
  return {
    ...flag,
    ...(flag.gates ? { gates } : {}),
    fallthrough: { variation: control },
  }
}

const entriesOf = (log: readonly AuditEntry[], key: string) => log.filter(e => e.flag === key)

/** The flag before the last rise of its exposure, or `null` when that rise made the flag. */
export function rollbackFlag(log: readonly AuditEntry[], key: string): Flag | null {
  const rise = entriesOf(log, key)
    .reverse()
    .find(e => exposure(e.after) > exposure(e.before))
  return (rise?.before as Flag | null | undefined) ?? null
}

/** The time in ms of the last entry of a flag that changed its exposure. */
export function lastExposureChange(log: readonly AuditEntry[], key: string): number | undefined {
  const change = entriesOf(log, key)
    .reverse()
    .find(e => exposure(e.after) !== exposure(e.before))
  return change ? Date.parse(change.at) : undefined
}

/** 24 hours: how long a flag holds at 100% before `rollout.completed`. */
export const ROLLOUT_HOLD_MS = 86_400_000

/**
 * Is the rollout of a flag complete at `now`? The flag reached an exposure of 1, kept it for
 * `holdMs` with no drop and no halt, and the log has no `rollout.completed` since it reached 1.
 */
export function rolloutComplete(
  log: readonly AuditEntry[],
  key: string,
  now: number,
  holdMs: number = ROLLOUT_HOLD_MS,
): boolean {
  const reached = heldSince(entriesOf(log, key))
  return reached !== undefined && now - reached >= holdMs
}

/**
 * The time in ms when the flag reached an exposure of 1, or `undefined` when it does not hold it
 * or has a `rollout.completed` since then.
 */
function heldSince(entries: readonly AuditEntry[]): number | undefined {
  let reached: number | undefined
  let completed = false
  for (const e of entries) {
    if (exposure(e.after) < 1 || e.action === 'rollout.halted') reached = undefined
    else if (exposure(e.before) < 1) {
      reached = Date.parse(e.at)
      completed = false
    }
    if (e.action === 'rollout.completed') completed = true
  }
  return completed ? undefined : reached
}
