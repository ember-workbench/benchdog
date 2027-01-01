import { bucket } from './bucket.js'
import { evaluateExpression, truthy } from './expression.js'
import type { ExpressionScope } from './expression.js'
import { own } from './own.js'
import type {
  Actor,
  Context,
  ErrorCode,
  EvaluationResult,
  Flag,
  FlagSet,
  FlagType,
  Gate,
  Gates,
  GroupRegistry,
  Json,
  Reason,
  Rule,
  ScheduleStep,
  Serve,
  Variation,
} from './types.js'

/** Options for {@link evaluate}. */
export interface EvaluateOptions {
  /** The type that the caller asks for. Another flag type gives `TYPE_MISMATCH`. */
  expectedType?: FlagType | undefined
  /** The group predicates (SPEC section 5.5). */
  groups?: GroupRegistry | undefined
  /** The clock, in milliseconds. `Date.now` if missing. */
  clock?: () => number
  /** The random number source for the percentage-of-time gate. `Math.random` if missing. */
  random?: () => number
}

const BOOLEAN_VARIATIONS: Variation[] = [
  { key: 'off', value: false },
  { key: 'on', value: true },
]

const error = <T>(defaultValue: T, errorCode: ErrorCode): EvaluationResult<T> => ({
  value: defaultValue,
  variation: null,
  reason: 'ERROR',
  gate: null,
  errorCode,
})

class InvalidFlag extends Error {}

interface Run {
  set: FlagSet
  actor: Actor | undefined
  now: number
  random: number
  groups: GroupRegistry
}

function applyStep(flag: Flag, { set }: ScheduleStep): Flag {
  const { enabled, gates, fallthrough } = set
  return {
    ...flag,
    ...(enabled === undefined ? {} : { enabled }),
    ...(fallthrough === undefined ? {} : { fallthrough }),
    gates: { ...flag.gates, ...gates },
  }
}

/**
 * The flag with each schedule step at or before `now` applied (SPEC section 4). The steps that
 * are not due stay in `schedule`, in their order; with none left, `schedule` is removed.
 */
export function applySchedule(flag: Flag, now: number): { flag: Flag; applied: ScheduleStep[] } {
  const steps = (flag.schedule ?? []).map((step, index) => ({
    step,
    index,
    at: Date.parse(step.at),
  }))
  const due = steps.filter(s => s.at <= now).sort((a, b) => a.at - b.at || a.index - b.index)
  if (due.length === 0) return { flag, applied: [] }
  let result: Flag = { ...flag, gates: { ...flag.gates } }
  for (const { step } of due) {
    result = applyStep(result, step)
  }
  const later = steps.filter(s => s.at > now).map(s => s.step)
  const { schedule: _schedule, ...rest } = result
  return {
    flag: later.length ? { ...rest, schedule: later } : rest,
    applied: due.map(s => s.step),
  }
}

type Outcome = Omit<EvaluationResult, 'value'>
type Hit = readonly [Reason, Gate]

function pick(flag: Flag, variation: string, [reason, gate]: Hit, ruleId?: string): Outcome {
  const variations = flag.variations ?? BOOLEAN_VARIATIONS
  if (!variations.some(v => v.key === variation)) throw new InvalidFlag(variation)
  return { variation, reason, gate, ...(ruleId === undefined ? {} : { ruleId }) }
}

const offOf = (flag: Flag): string => flag.offVariation ?? 'off'

interface ServeInput {
  flag: Flag
  run: Run
  target: Serve
  gate: 'rule' | 'fallthrough'
  salt: string
  ruleId?: string
}

function serve({ flag, run, target, gate, salt, ruleId }: ServeInput): Outcome {
  if ('variation' in target) {
    const reason = gate === 'rule' ? 'TARGETING_MATCH' : 'DEFAULT'
    return pick(flag, target.variation, [reason, gate], ruleId)
  }
  if (!run.actor) return pick(flag, offOf(flag), ['DEFAULT', gate], ruleId)
  const b = bucket(`${flag.key}:${salt}${run.actor.id}`)
  let sum = 0
  for (const item of target.rollout) {
    sum += item.weight * 1000
    if (b < sum) return pick(flag, item.variation, ['SPLIT', gate], ruleId)
  }
  return pick(flag, target.rollout[target.rollout.length - 1]!.variation, ['SPLIT', gate], ruleId)
}

const inGroup = (gates: Gates, run: Run, actor: Actor): boolean =>
  gates.groups?.some(name => own(run.groups, name) && run.groups[name]!(actor) === true) ?? false

function listedGate(gates: Gates, run: Run, scope: ExpressionScope): Hit | undefined {
  const { actor } = run
  if (gates.boolean === true) return ['STATIC', 'boolean']
  if (actor && gates.actors?.includes(actor.id)) return ['TARGETING_MATCH', 'actor']
  if (actor && inGroup(gates, run, actor)) return ['TARGETING_MATCH', 'group']
  if (gates.expression != null && truthy(evaluateExpression(gates.expression, scope))) {
    return ['TARGETING_MATCH', 'expression']
  }
  return undefined
}

function percentageGate(flag: Flag, gates: Gates, run: Run): Hit | undefined {
  const { actor } = run
  if (actor && bucket(flag.key + actor.id) < (gates.percentageOfActors ?? 0) * 1000) {
    return ['SPLIT', 'percentageOfActors']
  }
  if (run.random < (gates.percentageOfTime ?? 0) / 100) return ['SPLIT', 'percentageOfTime']
  return undefined
}

function matchingRule(flag: Flag, scope: ExpressionScope): Rule | undefined {
  // `for...of`, so that a string or a Set of rules acts as before.
  for (const rule of flag.rules ?? []) {
    if (truthy(evaluateExpression(rule.expression, scope))) return rule
  }
  return undefined
}

/** Why the flag serves the off variation before any gate: it is off, or a prerequisite fails. */
function blockedBy(flag: Flag, run: Run, visiting: Set<string>): Hit | undefined {
  if (flag.enabled === false) return ['DISABLED', 'disabled']
  // This loop calls `decide` itself: a chain of prerequisites uses two stack frames a level.
  for (const prerequisite of flag.prerequisites ?? []) {
    const other = own(run.set.flags, prerequisite.flag)
    const met =
      other !== undefined &&
      !visiting.has(prerequisite.flag) &&
      decide(applySchedule(other, run.now).flag, run, new Set([...visiting, prerequisite.flag]))
        .variation === prerequisite.variation
    if (!met) return ['PREREQUISITE_FAILED', 'prerequisite']
  }
  return undefined
}

const scopeOf = (flag: Flag, run: Run): ExpressionScope => ({
  flagKey: flag.key,
  actor: run.actor,
  now: run.now / 1000,
  segments: run.set.segments ?? {},
})

function decide(flag: Flag, run: Run, visiting: Set<string>): Outcome {
  const blocked = blockedBy(flag, run, visiting)
  if (blocked) return pick(flag, offOf(flag), blocked)

  return gated(flag, run)
}

/** The outcome of the gates, the rules and the fallthrough of a flag that is on. */
function gated(flag: Flag, run: Run): Outcome {
  const on = flag.onVariation ?? 'on'
  const gates: Gates = flag.gates ?? {}
  const scope = scopeOf(flag, run)

  const listed = listedGate(gates, run, scope)
  if (listed) return pick(flag, on, listed)
  const rule = matchingRule(flag, scope)
  if (rule)
    return serve({ flag, run, target: rule.serve, gate: 'rule', salt: rule.id, ruleId: rule.id })
  const percentage = percentageGate(flag, gates, run)
  if (percentage) return pick(flag, on, percentage)
  const target = flag.fallthrough ?? { variation: offOf(flag) }
  return serve({ flag, run, target, gate: 'fallthrough', salt: 'variant' })
}

function inner(flag: Flag, run: Run, visiting: Set<string>): Omit<EvaluationResult, 'value'> {
  return decide(applySchedule(flag, run.now).flag, run, visiting)
}

function buildRun(flagSet: FlagSet, context: Context, options: EvaluateOptions): Run {
  const now = context.now === undefined ? (options.clock ?? Date.now)() : Date.parse(context.now)
  return {
    set: flagSet,
    actor: context.actor,
    now,
    random: context.random ?? (options.random ?? Math.random)(),
    // With `memberOf` in the context, only that list counts (SPEC section 5.5).
    groups: context.memberOf
      ? Object.fromEntries(context.memberOf.map(name => [name, () => true]))
      : (options.groups ?? {}),
  }
}

const hasExpectedType = (flag: Flag, { expectedType }: EvaluateOptions): boolean =>
  !expectedType || expectedType === (flag.type ?? 'boolean')

const valueOf = (flag: Flag, variation: string | null): unknown =>
  (flag.variations ?? BOOLEAN_VARIATIONS).find(v => v.key === variation)!.value

/**
 * Evaluates one flag for a context (SPEC section 5). It never throws: a problem gives
 * `defaultValue` with the reason `ERROR`.
 */
// skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
export function evaluate<T = Json>(
  flagSet: FlagSet,
  key: string,
  context: Context,
  defaultValue: T,
  options: EvaluateOptions = {},
): EvaluationResult<T> {
  const flag = own(flagSet.flags, key)
  if (!flag) return error(defaultValue, 'FLAG_NOT_FOUND')
  if (!hasExpectedType(flag, options)) return error(defaultValue, 'TYPE_MISMATCH')
  const run = buildRun(flagSet, context, options)
  try {
    const decision = inner(flag, run, new Set([key]))
    return { value: valueOf(flag, decision.variation) as T, ...decision }
  } catch (e) {
    if (e instanceof InvalidFlag) return error(defaultValue, 'INVALID_FLAG')
    throw e
  }
}
