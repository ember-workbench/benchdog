import { combine, evalCondition, negate, partial } from './condition.js'
import type { Scope } from './condition.js'
import type {
  Condition,
  Context,
  Decision,
  ExplainStep,
  Policy,
  Principal,
  QueryPlan,
  Resource,
} from './types.js'

/** True when a permission pattern matches a permission (SPEC 11.1). */
export function patternMatches(pattern: string, permission: string): boolean {
  if (pattern === '*' || pattern === permission) return true
  return pattern.endsWith('.*') && permission.startsWith(pattern.slice(0, -1))
}

const anyMatches = (patterns: readonly string[], permission: string) =>
  patterns.some(p => patternMatches(p, permission))

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * One step of the decision order (SPEC 11.5), with the condition that makes it match. The
 * steps are in order; the first step whose condition is true decides.
 */
export interface DecisionRow {
  step: ExplainStep['step']
  name: string
  allow: boolean
  when: Condition
}

/**
 * The rows that can match `permission` for this principal, in the order of SPEC 11.5: deny
 * rules, roles, direct permissions, allow rules. Each group is in sorted order.
 */
export function decisionRows(
  policy: Policy,
  principal: Principal,
  permission: string,
): DecisionRow[] {
  const rules = (effect: 'allow' | 'deny') =>
    policy.rules
      .filter(r => r.effect === effect && anyMatches(r.permissions, permission))
      .sort((a, b) => byCodePoint(a.name, b.name))
      .map(r => ({ step: effect, name: r.name, allow: effect === 'allow', when: r.when }))
  const roles = [...new Set(principal.roles)]
    .filter(
      r => Object.hasOwn(policy.roles, r) && anyMatches(policy.roles[r]!.permissions, permission),
    )
    .sort(byCodePoint)
    .map(name => ({ step: 'role' as const, name, allow: true, when: true }))
  const permissions = [...new Set(principal.permissions ?? [])]
    .filter(p => patternMatches(p, permission))
    .sort(byCodePoint)
    .map(name => ({ step: 'permission' as const, name, allow: true, when: true }))
  return [...rules('deny'), ...roles, ...permissions, ...rules('allow')]
}

const policyName = (row: DecisionRow) =>
  `${row.step === 'deny' || row.step === 'allow' ? 'rule' : row.step}:${row.name}`

/** Turns a matched row into a decision. */
export function decisionFor(row: DecisionRow | undefined): Decision {
  if (!row) return { allow: false, reason: 'NO_MATCH' }
  return { allow: row.allow, reason: row.allow ? 'ALLOW' : 'DENY', policy: policyName(row) }
}

const scopeOf = (principal: Principal, resource: Resource | undefined, context: Context) =>
  ({ principal, ...(resource ? { resource } : {}), context }) satisfies Scope

/** The reference decision of SPEC 11.5. */
// skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
export function decide(
  policy: Policy,
  principal: Principal,
  action: string,
  resource: Resource,
  context: Context = {},
  options: { explain?: boolean } = {},
): Decision {
  const scope = scopeOf(principal, resource, context)
  const trace: ExplainStep[] = []
  let decided: DecisionRow | undefined
  for (const row of decisionRows(policy, principal, `${resource.kind}.${action}`)) {
    const matched = evalCondition(row.when, scope)
    if (options.explain) trace.push({ step: row.step, name: row.name, matched })
    if (matched && !decided) {
      decided = row
      if (!options.explain) break
    }
  }
  const decision = decisionFor(decided)
  return options.explain ? { ...decision, trace } : decision
}

/**
 * The plan for rows in decision order (SPEC 11.7): a resource is allowed when the first row
 * whose condition is true allows. Conditions on the principal and the context are known.
 */
export function planFromRows(
  rows: DecisionRow[],
  principal: Principal,
  context: Context = {},
): QueryPlan {
  const known = scopeOf(principal, undefined, context)
  const allowed: Condition[] = []
  const earlier: Condition[] = []
  for (const row of rows) {
    const when = partial(row.when, known)
    if (row.allow) allowed.push(combine('and', [...earlier.map(negate), when]))
    earlier.push(when)
    if (when === true) break
  }
  return toPlan(combine('or', allowed))
}

export const toPlan = (c: Condition): QueryPlan =>
  c === true ? 'always' : c === false ? 'never' : { condition: c }

/** The reference plan of SPEC 11.7. */
// skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
export function plan(
  policy: Policy,
  principal: Principal,
  action: string,
  kind: string,
  context: Context = {},
): QueryPlan {
  return planFromRows(decisionRows(policy, principal, `${kind}.${action}`), principal, context)
}

/** True when a plan allows a resource. */
export function evaluatePlan(plan: QueryPlan, resource: Resource): boolean {
  if (plan === 'always') return true
  if (plan === 'never') return false
  return evalCondition(plan.condition, { resource })
}
