import { captureErrors, checkPattern } from '@benchdog-ts/core'
import type {
  Experiment,
  Flag,
  FlagSet,
  Metric,
  ObserveRules,
  ReplayQuery,
  ReplaySignal,
} from '@benchdog-ts/core'

import { invalid } from './problem.js'
import { validateObserveRules } from './validators.js'

/** The longest time range of an Observe query: 400 days. */
const MAX_RANGE_MS = 400 * 86_400_000

/** The `from` and `to` query parameters of an Observe route. */
export function readRange(url: URL): { from: string; to: string } {
  const from = url.searchParams.get('from')
  const to = url.searchParams.get('to')
  if (!from || !to) throw invalid('"from" and "to" are required (ISO 8601 times)')
  const start = Date.parse(from)
  const end = Date.parse(to)
  if (Number.isNaN(start) || Number.isNaN(end))
    throw invalid('"from" and "to" must be ISO 8601 times')
  if (start >= end) throw invalid('"from" must be before "to"')
  if (end - start > MAX_RANGE_MS) throw invalid('The time range must be 400 days or less')
  return { from: new Date(start).toISOString(), to: new Date(end).toISOString() }
}

/** The longest range of a distinct count or an hour aggregate (NFR-2 of the console API data PRD). */
const MAX_AGGREGATE_RANGE_MS = 7 * 86_400_000

/** `from` and `to` of an aggregate route: 7 days or less, else 422. */
export function readAggregateRange(url: URL): { from: string; to: string } {
  const range = readRange(url)
  if (Date.parse(range.to) - Date.parse(range.from) > MAX_AGGREGATE_RANGE_MS) {
    throw invalid('The time range must be 7 days or less')
  }
  return range
}

const REPLAY_SIGNALS: readonly ReplaySignal[] = ['error', 'failed', 'rage', 'dead']

/** The range of `GET /observe/replays`: the one of the query, else the last `days`. */
const replayRange = (url: URL): { from: string; to: string } => {
  const p = url.searchParams
  if (p.has('from') || p.has('to')) return readRange(url)
  const days = Number(p.get('days') ?? 7)
  if (![1, 7, 30].includes(days)) throw invalid('"days" must be 1, 7 or 30')
  const to = Date.now()
  return {
    from: new Date(to - days * 86_400_000).toISOString(),
    to: new Date(to + 1).toISOString(),
  }
}

/** The `minDurationMs` of a replay query. */
const readMinDuration = (value: string | null): number => {
  const min = Number(value)
  if (!Number.isInteger(min) || min < 0)
    throw invalid('"minDurationMs" must be a whole number of 0 or more')
  return min
}

/**
 * The query of `GET /observe/replays`: `from` and `to`, or `days` (1, 7 or 30; default 7), and
 * the filters `q`, `signal` (more than one is AND) and `minDurationMs`.
 */
export function readReplayQuery(url: URL): ReplayQuery {
  const p = url.searchParams
  const range = replayRange(url)
  const signals = p.getAll('signal')
  if (signals.some(s => !REPLAY_SIGNALS.includes(s as ReplaySignal))) {
    throw invalid('"signal" must be error, failed, rage or dead')
  }
  const query: ReplayQuery = { ...range }
  if (signals.length) query.signals = signals as ReplaySignal[]
  const q = p.get('q')?.trim()
  if (q) query.q = q
  if (p.has('minDurationMs')) query.minDurationMs = readMinDuration(p.get('minDurationMs'))
  return query
}

/** The smallest salt for a hash rule: the Collector `hmac-sha256` needs a key of 32 bytes. */
const MIN_SALT_BYTES = 32

/** A new salt: 32 random bytes as 64 lowercase hex characters. */
const newSalt = (): string =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('')

/** Checks the rules of the schema, of the capture and of each pattern. */
const checkRules = (value: unknown): ObserveRules => {
  if (!validateObserveRules(value)) {
    const first = validateObserveRules.errors?.[0]
    throw invalid(
      `The rules are not valid: ${first?.instancePath || '/'} ${first?.message ?? ''}`.trim(),
    )
  }
  const rules = value as ObserveRules
  const captureProblems = captureErrors(rules.capture)
  if (captureProblems.length > 0) throw invalid(captureProblems.join(' '))
  for (const rule of rules.redact ?? []) {
    if (rule.pattern === undefined) continue
    const errors = checkPattern(rule.pattern)
    if (errors.length > 0) throw invalid(`The pattern of rule "${rule.id}": ${errors.join(' ')}`)
  }
  return rules
}

/** Checks the rules of `PUT /observe/rules`, and gives a salt to a hash rule that has none. */
export function readRules(value: unknown): ObserveRules {
  const rules = checkRules(value)
  if (!(rules.redact ?? []).some(r => r.action === 'hash')) return rules
  if (rules.salt === undefined) return { ...rules, salt: newSalt() }
  if (new TextEncoder().encode(rules.salt).length < MIN_SALT_BYTES) {
    throw invalid(
      'The salt must have 32 bytes or more, because the Collector hash needs it. Leave it out, and the server makes one.',
    )
  }
  return rules
}

/** A consent choice in a request body: `null`, or an object of booleans (OBSERVE.md section 3). */
export function readChoice(
  value: unknown,
): { analytics?: boolean; replay?: boolean; marketing?: boolean } | null {
  if (value === null) return null
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([k, v]) => ['analytics', 'replay', 'marketing'].includes(k) && typeof v === 'boolean',
    )
  ) {
    return value as { analytics?: boolean; replay?: boolean; marketing?: boolean }
  }
  throw invalid(
    '"choice" must be null, or an object with the booleans analytics, replay and marketing',
  )
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

const AGGREGATES = ['count', 'sum', 'conversion']

/** Checks the id, the event and the aggregate of a metric. */
const checkMetricKind = (m: Partial<Metric>, name: string) => {
  if (!isText(m.id) || !isText(m.event)) throw invalid(`"${name}" needs an id and an event`)
  if (!AGGREGATES.includes(m.aggregate as string)) {
    throw invalid(`The aggregate of "${m.id}" must be count, sum or conversion`)
  }
  if (m.aggregate === 'sum' && !isText(m.property))
    throw invalid(`The sum "${m.id}" needs a property`)
}

/** Checks the window and the direction of a metric. */
const checkMetricWindow = (m: Partial<Metric>) => {
  if (!Number.isInteger(m.windowDays) || m.windowDays! < 1 || m.windowDays! > 90) {
    throw invalid(`The window of "${m.id}" must be 1 to 90 days`)
  }
  if (m.direction !== 'increase' && m.direction !== 'decrease') {
    throw invalid(`The direction of "${m.id}" must be increase or decrease`)
  }
}

function readMetric(value: unknown, name: string): Metric {
  const m = value as Partial<Metric> | null
  if (!m || typeof m !== 'object') throw invalid(`"${name}" must be a metric`)
  checkMetricKind(m, name)
  checkMetricWindow(m)
  return m as Metric
}

/** Checks that the control and each treatment are variations of the flag. */
const checkArms = (e: Partial<Experiment>, flag: Flag) => {
  const variations = (flag.variations ?? [{ key: 'off' }, { key: 'on' }]).map(v => v.key)
  if (!Array.isArray(e.treatments) || e.treatments.length === 0) {
    throw invalid('"treatments" needs one variation or more')
  }
  for (const v of [e.control, ...e.treatments]) {
    if (!isText(v) || !variations.includes(v)) {
      throw invalid(`The flag "${flag.key}" has no variation "${String(v)}"`)
    }
  }
}

/** Checks the primary metric and the guardrails of an experiment. */
const checkMetrics = (e: Partial<Experiment>) => {
  readMetric(e.primary, 'primary')
  if (!Array.isArray(e.guardrails)) throw invalid('"guardrails" must be a list')
  e.guardrails.forEach((g, i) => readMetric(g, `guardrails/${i}`))
}

/** Checks an experiment of `PUT /observe/experiments/:key` against the flags of the environment. */
export function readExperiment(value: unknown, key: string, set: FlagSet): Experiment {
  const e = value as Partial<Experiment> | null
  if (!e || typeof e !== 'object') throw invalid('"experiment" is required')
  if (e.key !== key) throw invalid(`The body key "${String(e.key)}" is not the path key "${key}"`)
  const flag = isText(e.flag) ? set.flags[e.flag] : undefined
  if (!flag) throw invalid(`The flag "${String(e.flag)}" does not exist`)
  checkArms(e, flag)
  checkMetrics(e)
  if (typeof e.minimumEffect !== 'number' || !(e.minimumEffect > 0)) {
    throw invalid('"minimumEffect" must be a number above 0')
  }
  if (!['draft', 'running', 'stopped'].includes(e.status as string)) {
    throw invalid('"status" must be draft, running or stopped')
  }
  return e as Experiment
}
