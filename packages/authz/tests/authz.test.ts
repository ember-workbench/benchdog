import { describe, expect, it } from 'vitest'

import {
  MemoryGrantStore,
  UnsupportedPlanError,
  createAuthz,
  evaluatePlan,
  memoryEngine,
} from '../src/index.js'
import type { Decision, Policy, PolicyEngine, Principal, Resource } from '../src/index.js'

const policy: Policy = {
  roles: {
    viewer: { permissions: ['invoice.read'] },
    owner: { permissions: ['invoice.*'] },
  },
  rules: [
    {
      name: 'freeze',
      effect: 'deny',
      permissions: ['invoice.void'],
      when: { eq: [{ ref: 'context.freeze' }, true] },
    },
  ],
}

const ana: Principal = {
  id: 'ana',
  kind: 'user',
  tenant: 'acme',
  roles: ['viewer'],
  attributes: {},
}
const invoice = (id: string, tenant?: string): Resource => ({
  kind: 'invoice',
  id,
  attributes: {},
  ...(tenant ? { tenant } : {}),
})

describe('createAuthz', () => {
  it('merges claim roles with store grants before the check', async () => {
    const grants = new MemoryGrantStore()
    await grants.grant({ subject: 'ana', role: 'owner', resource: { kind: 'invoice', id: 'i1' } })
    const authz = createAuthz({ engine: memoryEngine(policy), grants })

    expect((await authz.can(ana, 'void', invoice('i1'))).allow).toBe(true)
    expect((await authz.can(ana, 'void', invoice('i2'))).allow).toBe(false)
    expect((await authz.can(ana, 'read', invoice('i2'))).allow).toBe(true)
  })

  it('uses the resource tenant: claim roles do not reach another tenant', async () => {
    const authz = createAuthz({ engine: memoryEngine(policy) })
    expect(await authz.can(ana, 'read', invoice('i1', 'globex'))).toEqual({
      allow: false,
      reason: 'NO_MATCH',
    })
  })

  it('a store deny removes a claim role', async () => {
    const grants = new MemoryGrantStore()
    await grants.grant({ subject: 'ana', role: 'viewer', effect: 'deny', tenant: 'acme' })
    const authz = createAuthz({ engine: memoryEngine(policy), grants })
    expect((await authz.can(ana, 'read', invoice('i1'))).allow).toBe(false)
  })

  it('revoke removes a grant', async () => {
    const grants = new MemoryGrantStore()
    const g = { subject: 'ana', role: 'owner' }
    await grants.grant(g)
    await grants.revoke(g)
    expect(await grants.grantsFor('ana')).toEqual([])
  })

  it('fails closed with ERROR when the engine throws, and reports the decision', async () => {
    const broken: PolicyEngine = {
      check: () => Promise.reject(new Error('down')),
      checkMany: () => Promise.reject(new Error('down')),
      plan: () => Promise.reject(new Error('down')),
    }
    const seen: Decision[] = []
    const authz = createAuthz({ engine: broken, onDecision: e => void seen.push(e.decision) })
    expect(await authz.can(ana, 'read', invoice('i1'))).toEqual({ allow: false, reason: 'ERROR' })
    expect(seen).toEqual([{ allow: false, reason: 'ERROR' }])
  })

  it('canMany fails closed with ERROR for each check when the engine or the store throws', async () => {
    const down = () => Promise.reject(new Error('down'))
    const grants = new MemoryGrantStore()
    grants.grantsFor = down
    const engine = { ...memoryEngine(policy), checkMany: down }
    const checks = [
      { action: 'read', resource: invoice('i1') },
      { action: 'void', resource: invoice('i2', 'globex') },
    ]
    const denied: Decision = { allow: false, reason: 'ERROR' }
    for (const options of [{ engine }, { engine: memoryEngine(policy), grants }]) {
      const seen: Decision[] = []
      const authz = createAuthz({ ...options, onDecision: e => void seen.push(e.decision) })
      expect(await authz.canMany(ana, checks)).toEqual([denied, denied])
      expect(seen).toEqual([denied, denied])
    }
  })

  it('canMany keeps the order of the checks', async () => {
    const authz = createAuthz({ engine: memoryEngine(policy) })
    const got = await authz.canMany(ana, [
      { action: 'void', resource: invoice('i1') },
      { action: 'read', resource: invoice('i1') },
    ])
    expect(got.map(d => d.allow)).toEqual([false, true])
  })

  it('explain adds a trace', async () => {
    const authz = createAuthz({ engine: memoryEngine(policy, { explain: true }) })
    const d = await authz.can(ana, 'void', invoice('i1'), { freeze: true })
    expect(d.reason).toBe('DENY')
    expect(d.trace).toContainEqual({ step: 'deny', name: 'freeze', matched: true })
  })
})

describe('scope', () => {
  const grants = new MemoryGrantStore()
  const rows: Resource[] = [
    invoice('i1', 'acme'),
    invoice('i2', 'globex'),
    invoice('i3'),
    invoice('i4', 'globex'),
  ]

  it('agrees with can for every resource (tenant and resource grants)', async () => {
    await grants.grant({ subject: 'ana', role: 'owner', resource: { kind: 'invoice', id: 'i4' } })
    await grants.grant({
      subject: 'ana',
      role: 'viewer',
      effect: 'deny',
      resource: { kind: 'invoice', id: 'i3' },
    })
    const authz = createAuthz({ engine: memoryEngine(policy), grants })
    for (const action of ['read', 'void']) {
      const plan = await authz.scope(ana, action, 'invoice')
      const allowed = []
      for (const r of rows) if ((await authz.can(ana, action, r)).allow) allowed.push(r.id)
      expect(rows.filter(r => evaluatePlan(plan, r)).map(r => r.id)).toEqual(allowed)
    }
  })

  it('uses tenant grants for a tenant that is not the principal tenant', async () => {
    const store = new MemoryGrantStore()
    await store.grant({ subject: 'ana', role: 'viewer', tenant: 'globex' })
    const authz = createAuthz({ engine: memoryEngine(policy), grants: store })
    const plan = await authz.scope({ ...ana, roles: [] }, 'read', 'invoice')
    expect(rows.filter(r => evaluatePlan(plan, r)).map(r => r.id)).toEqual(['i2', 'i4'])
  })

  it('a principal with no grants gets never', async () => {
    const authz = createAuthz({ engine: memoryEngine(policy) })
    expect(await authz.scope({ ...ana, roles: [] }, 'read', 'invoice')).toBe('never')
  })

  it('UnsupportedPlanError is an Error with a name', () => {
    const e = new UnsupportedPlanError('x')
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe('UnsupportedPlanError')
  })
})
