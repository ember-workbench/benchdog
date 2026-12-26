import { toPlan } from '@benchdog-ts/authz'
import type {
  Context,
  Decision,
  Policy,
  PolicyEngine,
  Principal,
  QueryPlan,
  Resource,
} from '@benchdog-ts/authz'
import { PlanKind } from '@cerbos/core'
import type { Client, Value } from '@cerbos/core'
import { HTTP } from '@cerbos/http'

import { RESERVED, conditionCel } from './cel.js'
import { conditionFromPlan } from './plan.js'

export { RESERVED, conditionCel, refCel } from './cel.js'
export { conditionFromPlan } from './plan.js'
export type { PlanNode } from './plan.js'

/** The role that the adapter gives each principal, so that `roles: ["*"]` rules match. */
export const ANY_ROLE = 'benchdog:principal'

/** A permission pattern (`invoice.read`, `invoice.*`, `*`) as a Cerbos action. */
export const actionOf = (pattern: string): string => {
  const dot = pattern.indexOf('.')
  return dot < 0 ? pattern : `${pattern.slice(0, dot)}:${pattern.slice(dot + 1)}`
}

export interface CerbosRule {
  name: string
  actions: string[]
  effect: 'EFFECT_ALLOW' | 'EFFECT_DENY'
  roles: string[]
  condition?: { match: { expr: string } }
  output?: { when: { ruleActivated: string } }
}

export interface CerbosPolicyDocument {
  apiVersion: 'api.cerbos.dev/v1'
  resourcePolicy: { version: string; resource: string; rules: CerbosRule[] }
}

export interface CerbosPolicyOptions {
  /** The Cerbos resource kind for all Benchdog kinds. Default: `benchdog`. */
  resourceKind?: string
  /** The policy version. Default: `default`. */
  version?: string
}

/** The action of the explain policy. */
export const EXPLAIN_ACTION = 'explain'

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const cel = (x: unknown) => JSON.stringify(x)

/** True when the pattern `p` matches the permission of the check (SPEC 11.1). */
const matches = (p: string) =>
  `(${p} == "*" || ${p} == P.attr.bd_permission || (${p}.endsWith(".*") && P.attr.bd_permission.startsWith(${p}.substring(0, size(${p}) - 1))))`

const anyMatches = (patterns: string[]) => `${cel(patterns)}.exists(p, ${matches('p')})`

const roleRules = (policy: Policy): CerbosRule[] =>
  Object.keys(policy.roles)
    .sort(byCodePoint)
    .map((role, i) => ({
      name: `bd_role_${i}`,
      actions: policy.roles[role]!.permissions.map(actionOf),
      effect: 'EFFECT_ALLOW',
      roles: [role],
    }))

const permissionsRule = (): CerbosRule => ({
  name: 'bd_permissions',
  actions: ['*'],
  effect: 'EFFECT_ALLOW',
  roles: ['*'],
  condition: { match: { expr: `P.attr.bd_permissions.exists(p, ${matches('p')})` } },
})

const policyRules = (policy: Policy): CerbosRule[] =>
  policy.rules.map((rule, i) => ({
    name: `bd_rule_${i}`,
    actions: rule.permissions.map(actionOf),
    effect: rule.effect === 'deny' ? 'EFFECT_DENY' : 'EFFECT_ALLOW',
    roles: ['*'],
    condition: { match: { expr: conditionCel(rule.when) } },
  }))

/** The CEL list of the names of the rules of one effect that match. */
const named = (policy: Policy, effect: 'allow' | 'deny') =>
  `[${policy.rules
    .filter(r => r.effect === effect)
    .map(r => `(${anyMatches(r.permissions)} && ${conditionCel(r.when)}) ? ${cel(r.name)} : ""`)
    .join(', ')}].filter(n, n != "")`

/** The CEL expression of the output of the explain policy. */
const explainOutput = (policy: Policy): string => {
  const roles = Object.fromEntries(Object.entries(policy.roles).map(([k, r]) => [k, r.permissions]))
  return `{"deny": ${named(policy, 'deny')}, "role": P.roles.filter(r, r in ${cel(roles)} && ${cel(roles)}[r].exists(p, ${matches('p')})), "permission": P.attr.bd_permissions.filter(p, ${matches('p')}), "allow": ${named(policy, 'allow')}}`
}

const explainRule = (policy: Policy): CerbosRule => ({
  name: 'bd_explain',
  actions: [EXPLAIN_ACTION],
  effect: 'EFFECT_ALLOW',
  roles: ['*'],
  output: { when: { ruleActivated: explainOutput(policy) } },
})

/**
 * The default model (SPEC 11.5) as two Cerbos resource policies:
 *
 * - The decision policy (resource `<kind>`). A Benchdog permission `<kind>.<action>` is the
 *   Cerbos action `<kind>:<action>`. Deny rules win, as in Cerbos.
 * - The explain policy (resource `<kind>_explain`, action `explain`). Its one rule has an
 *   output with the names of all the rules, roles and permissions that match. Cerbos stops at
 *   the first rule that decides, so the outputs of the decision policy cannot give the first
 *   name in sorted order.
 */
export function cerbosPolicies(
  policy: Policy,
  options: CerbosPolicyOptions = {},
): [CerbosPolicyDocument, CerbosPolicyDocument] {
  if (Object.hasOwn(policy.roles, ANY_ROLE))
    throw new Error(`Cerbos: the role name "${ANY_ROLE}" is for the adapter.`)
  const version = options.version ?? 'default'
  const resource = options.resourceKind ?? 'benchdog'
  const rules = [...roleRules(policy), permissionsRule(), ...policyRules(policy)]
  return [
    { apiVersion: 'api.cerbos.dev/v1', resourcePolicy: { version, resource, rules } },
    {
      apiVersion: 'api.cerbos.dev/v1',
      resourcePolicy: {
        version,
        resource: `${resource}_explain`,
        rules: [explainRule(policy)],
      },
    },
  ]
}

export interface CerbosEngineOptions extends CerbosPolicyOptions {
  /** The Cerbos HTTP API, for example `http://127.0.0.1:3592`. Or give `client`. */
  url?: string
  /** A Cerbos client (`@cerbos/grpc` or `@cerbos/http`). */
  client?: Client
}

export interface CerbosEngine extends PolicyEngine {
  /** True when Cerbos has a policy for the resource kind. */
  loaded(principal: Principal): Promise<boolean>
}

const reservedCheck = (attributes: Record<string, unknown>, what: string) => {
  for (const name of RESERVED)
    if (Object.hasOwn(attributes, name))
      throw new Error(`Cerbos: the ${what} attribute "${name}" is for the adapter.`)
  return attributes as Record<string, Value>
}

/**
 * The Cerbos engine adapter. Put the two policies of `cerbosPolicies` in the Cerbos policy store
 * (for example as JSON files in the disk store). The engine does not write policies.
 */
export function cerbosEngine(options: CerbosEngineOptions): CerbosEngine {
  const client = options.client ?? new HTTP(options.url ?? 'http://127.0.0.1:3592')
  const kind = options.resourceKind ?? 'benchdog'
  const policyVersion = options.version ?? 'default'

  const principalOf = (p: Principal, permission: string, ctx: Context) => ({
    id: p.id,
    roles: [...new Set([...p.roles, ANY_ROLE])],
    attr: {
      ...reservedCheck(p.attributes, 'principal'),
      ...(p.tenant === undefined ? {} : { bd_tenant: p.tenant }),
      bd_permissions: p.permissions ?? [],
      bd_permission: permission,
      bd_context: ctx as Record<string, Value>,
    },
  })
  const resourceOf = (r: Resource) => ({
    kind,
    policyVersion,
    id: r.id ?? '-',
    attr: {
      ...reservedCheck(r.attributes, 'resource'),
      ...(r.tenant === undefined ? {} : { bd_tenant: r.tenant }),
      bd_has_id: r.id !== undefined,
    },
  })

  async function check(
    p: Principal,
    action: string,
    r: Resource,
    ctx: Context = {},
  ): Promise<Decision> {
    const permission = `${r.kind}.${action}`
    const cerbosAction = actionOf(permission)
    const resource = resourceOf(r)
    const response = await client.checkResources({
      principal: principalOf(p, permission, ctx),
      resources: [
        { resource, actions: [cerbosAction] },
        { resource: { ...resource, kind: `${kind}_explain` }, actions: [EXPLAIN_ACTION] },
      ],
    })
    const [decision, explain] = response.results
    const output = explain?.outputs.find(o => o.action === EXPLAIN_ACTION)
    if (!decision || !output || output.error)
      throw new Error(`Cerbos: no explain output for ${kind}_explain. ${output?.error ?? ''}`)
    return decisionOf(decision.isAllowed(cerbosAction) === true, output.value as Explain)
  }

  async function plan(p: Principal, action: string, k: string, ctx: Context = {}) {
    const permission = `${k}.${action}`
    const result = await client.planResources({
      principal: principalOf(p, permission, ctx),
      resource: { kind, policyVersion },
      action: actionOf(permission),
    })
    if (result.kind === PlanKind.CONDITIONAL) return toPlan(conditionFromPlan(result.condition))
    return (result.kind === PlanKind.ALWAYS_ALLOWED ? 'always' : 'never') as QueryPlan
  }

  return {
    check,
    checkMany: (p, checks, ctx) =>
      Promise.all(checks.map(c => check(p, c.action, c.resource, ctx))),
    plan,
    async loaded(p) {
      const resource = resourceOf({ kind: 'benchdog', id: 'probe', attributes: {} })
      const response = await client.checkResources({
        principal: principalOf(p, 'benchdog.probe', {}),
        resources: [
          { resource, actions: ['benchdog:probe'] },
          { resource: { ...resource, kind: `${kind}_explain` }, actions: [EXPLAIN_ACTION] },
        ],
        includeMetadata: true,
      })
      // With no policy, Cerbos gives `NO_MATCH` as the matched policy.
      return response.results.every(result => {
        const [effect] = Object.values(result.metadata?.actions ?? {})
        return effect?.matchedPolicy === `resource.${result.resource.kind}.v${policyVersion}`
      })
    },
  }
}

/** The output of the explain policy. */
type Explain = Record<'deny' | 'role' | 'permission' | 'allow', string[]>

/** The decision from the Cerbos effect and the names that match (SPEC 11.5). */
function decisionOf(allowed: boolean, explain: Explain): Decision {
  const first = (step: keyof Explain) => [...explain[step]].sort(byCodePoint)[0]
  const deny = first('deny')
  if (!allowed)
    return deny === undefined
      ? { allow: false, reason: 'NO_MATCH' }
      : { allow: false, reason: 'DENY', policy: `rule:${deny}` }
  if (deny !== undefined)
    throw new Error('Cerbos: the decision and the explain policies do not agree.')
  for (const [step, prefix] of [
    ['role', 'role'],
    ['permission', 'permission'],
    ['allow', 'rule'],
  ] as const) {
    const name = first(step)
    if (name !== undefined) return { allow: true, reason: 'ALLOW', policy: `${prefix}:${name}` }
  }
  throw new Error('Cerbos: the decision and the explain policies do not agree.')
}
