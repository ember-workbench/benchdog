import { combine, negate } from './condition.js'
import { toPlan } from './decide.js'
import { effectiveRoles } from './merge.js'
import type { Target } from './merge.js'
import type { TracerLike } from './sinks.js'
import type {
  Check,
  Condition,
  Context,
  Decision,
  Grant,
  GrantStore,
  PolicyEngine,
  Principal,
  QueryPlan,
  Ref,
  Resource,
} from './types.js'

export interface DecisionEvent {
  principal: Principal
  action: string
  resource: Resource
  context: Context
  decision: Decision
}

export interface AuthzOptions {
  engine: PolicyEngine
  /** The dashboard grants. With no store, only the claim roles count. */
  grants?: GrantStore
  /** Called after each check, for the audit and log sinks. It must not throw. */
  onDecision?: (event: DecisionEvent) => void
  /** An OpenTelemetry tracer: each check gets a span `benchdog.authz.check`. */
  tracer?: TracerLike
}

export interface Authz {
  can(
    principal: Principal,
    action: string,
    resource: Resource,
    context?: Context,
  ): Promise<Decision>
  canMany(principal: Principal, checks: Check[], context?: Context): Promise<Decision[]>
  /** The resources of `kind` that `can` allows, as a plan for an ORM adapter. */
  scope(principal: Principal, action: string, kind: string, context?: Context): Promise<QueryPlan>
  /** The principal with its effective roles for a target. */
  principalFor(principal: Principal, target: Target): Promise<Principal>
}

const ERROR: Decision = { allow: false, reason: 'ERROR' }

const targetOf = (principal: Principal, resource: Resource): Target => ({
  ...((resource.tenant ?? principal.tenant) !== undefined
    ? { tenant: (resource.tenant ?? principal.tenant)! }
    : {}),
  resource: { kind: resource.kind, ...(resource.id === undefined ? {} : { id: resource.id }) },
})

/** Makes the host-facing API: merge, check, scope and the decision hook (SPEC 11.4 to 11.7). */
export function createAuthz(options: AuthzOptions): Authz {
  const { engine, grants: store, onDecision } = options
  const grantsOf = async (p: Principal): Promise<Grant[]> => (store ? store.grantsFor(p.id) : [])
  const withRoles = (p: Principal, grants: Grant[], target: Target): Principal => ({
    ...p,
    roles: effectiveRoles(p, p.roles, grants, target),
  })
  const report = (e: DecisionEvent): Decision => {
    onDecision?.(e)
    return e.decision
  }

  async function can(p: Principal, action: string, resource: Resource, context: Context = {}) {
    const span = options.tracer?.startSpan('benchdog.authz.check', {
      attributes: {
        'benchdog.authz.action': action,
        'benchdog.authz.resource.kind': resource.kind,
        'benchdog.authz.principal.kind': p.kind,
      },
    })
    let decision: Decision
    try {
      const effective = withRoles(p, await grantsOf(p), targetOf(p, resource))
      decision = await engine.check(effective, action, resource, context)
    } catch {
      decision = ERROR
    }
    if (span) {
      span.setAttribute('benchdog.authz.allow', decision.allow)
      span.setAttribute('benchdog.authz.reason', decision.reason)
      if (decision.policy !== undefined) span.setAttribute('benchdog.authz.policy', decision.policy)
      span.end()
    }
    return report({ principal: p, action, resource, context, decision })
  }

  async function canMany(p: Principal, checks: Check[], context: Context = {}) {
    let grants: Grant[]
    try {
      grants = await grantsOf(p)
    } catch {
      return checks.map(c =>
        report({ principal: p, action: c.action, resource: c.resource, context, decision: ERROR }),
      )
    }
    // The checks share an engine call when they share the effective roles.
    const groups = new Map<string, { principal: Principal; items: number[] }>()
    checks.forEach((c, i) => {
      const principal = withRoles(p, grants, targetOf(p, c.resource))
      const key = principal.roles.join('\n')
      const group = groups.get(key) ?? { principal, items: [] }
      group.items.push(i)
      groups.set(key, group)
    })
    const out: Decision[] = new Array<Decision>(checks.length)
    for (const { principal, items } of groups.values()) {
      let got: Decision[]
      try {
        got = await engine.checkMany(
          principal,
          items.map(i => checks[i]!),
          context,
        )
      } catch {
        got = items.map(() => ERROR)
      }
      items.forEach((i, n) => {
        const { action, resource } = checks[i]!
        out[i] = report({ principal: p, action, resource, context, decision: got[n]! })
      })
    }
    return out
  }

  async function scope(p: Principal, action: string, kind: string, context: Context = {}) {
    const grants = await grantsOf(p)
    const planWith = async (target: Target): Promise<Condition> =>
      fromPlan(await engine.plan(withRoles(p, grants, target), action, kind, context))
    const tenantRef: Ref = { ref: 'resource.tenant' }
    // Each tenant that a grant names (and the principal's tenant) gets its own branch. Resources
    // with no tenant use the principal's tenant (SPEC 11.4). In any other tenant, only global
    // grants apply: a target with a tenant that no grant names stands for them.
    const tenants = [
      ...new Set([p.tenant, ...grants.map(g => g.tenant)].filter(t => t !== undefined)),
    ].sort()
    const inTenant = (t: string | undefined): Condition =>
      t === p.tenant
        ? combine('or', [
            { eq: [tenantRef, null] },
            ...(t === undefined ? [] : [{ eq: [tenantRef, t] } satisfies Condition]),
          ])
        : { eq: [tenantRef, t ?? null] }
    const byTenant = async (resource?: { kind: string; id: string }): Promise<Condition> => {
      const r = resource ? { resource } : {}
      const named = [...tenants, ...(p.tenant === undefined ? [undefined] : [])]
      const parts: Condition[] = []
      for (const t of named) {
        parts.push(
          combine('and', [
            inTenant(t),
            await planWith({ ...(t === undefined ? {} : { tenant: t }), ...r }),
          ]),
        )
      }
      const elsewhere = negate(combine('or', named.map(inTenant)))
      parts.push(combine('and', [elsewhere, await planWith({ tenant: '\u0000none', ...r })]))
      return combine('or', parts)
    }
    const ids = [
      ...new Set(grants.filter(g => g.resource?.kind === kind).map(g => g.resource!.id)),
    ].sort()
    const parts: Condition[] = []
    for (const id of ids) {
      parts.push(
        combine('and', [{ eq: [{ ref: 'resource.id' }, id] }, await byTenant({ kind, id })]),
      )
    }
    const rest = ids.length === 0 ? true : negate({ in: [{ ref: 'resource.id' }, ids] })
    parts.push(combine('and', [rest, await byTenant()]))
    return toPlan(combine('or', parts))
  }

  return {
    can,
    canMany,
    scope,
    principalFor: async (p, target) => withRoles(p, await grantsOf(p), target),
  }
}

const fromPlan = (plan: QueryPlan): Condition =>
  plan === 'always' ? true : plan === 'never' ? false : plan.condition
