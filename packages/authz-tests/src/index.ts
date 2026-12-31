import { readFileSync } from 'node:fs'

import { UnsupportedPlanError, evaluatePlan } from '@benchdog-ts/authz'
import type {
  Context,
  Decision,
  Grant,
  Policy,
  PolicyEngine,
  Principal,
  QueryPlan,
  Resource,
} from '@benchdog-ts/authz'
import { describe, expect, it } from 'vitest'

const spec = new URL('../../../spec/', import.meta.url)

/** Reads a file in `spec/vectors/authz/`. */
export function authzVectors<T>(name: 'decide' | 'plan' | 'merge' | 'claims'): T {
  return JSON.parse(readFileSync(new URL(`vectors/authz/${name}.json`, spec), 'utf8')) as T
}

export interface DecideCase {
  name: string
  principal: Principal
  action: string
  resource: Resource
  context: Context
  expect: Decision
  unsupported?: string[]
}

export interface PlanCase {
  name: string
  principal: Principal
  action: string
  kind: string
  context: Context
  resources: Resource[]
  expect: { plan: 'always' | 'never' | 'condition'; matches: string[] }
  unsupported?: string[]
}

export interface EngineVectorOptions {
  /** The engine name in the `unsupported` lists of the vectors. */
  engine: string
  /** False when the engine cannot report the deciding rule (SPEC 11.5). */
  reportsPolicy?: boolean
}

/** The kind of a plan: `always`, `never` or `condition`. */
export const planKind = (plan: QueryPlan): 'always' | 'never' | 'condition' =>
  typeof plan === 'string' ? plan : 'condition'

/**
 * Runs the `decide` and `plan` vectors against an engine. `makeEngine` gets the policy of the
 * vector file. A case that names the engine in `unsupported` MUST throw.
 */
export function engineVectors(
  name: string,
  makeEngine: (policy: Policy) => Promise<PolicyEngine> | PolicyEngine,
  options: EngineVectorOptions,
): void {
  const decide = authzVectors<{ policy: Policy; cases: DecideCase[] }>('decide')
  const plan = authzVectors<{ policy: Policy; cases: PlanCase[] }>('plan')
  const reportsPolicy = options.reportsPolicy ?? true

  describe(`${name}: spec/vectors/authz/decide.json`, () => {
    const engine = Promise.resolve().then(() => makeEngine(decide.policy))
    for (const c of decide.cases) {
      it(c.name, async () => {
        const e = await engine
        if (c.unsupported?.includes(options.engine)) {
          await expect(e.check(c.principal, c.action, c.resource, c.context)).rejects.toThrow()
          return
        }
        const got = await e.check(c.principal, c.action, c.resource, c.context)
        const { trace: _trace, ...decision } = got
        if (reportsPolicy) expect(decision).toEqual(c.expect)
        else
          expect({ allow: got.allow, reason: got.reason }).toEqual({
            allow: c.expect.allow,
            reason: c.expect.reason,
          })
      })
    }

    it('checkMany gives the same decisions in order', async () => {
      const e = await engine
      const cases = decide.cases.filter(
        c => !c.unsupported?.includes(options.engine) && Object.keys(c.context).length === 0,
      )
      const principal = cases[0]!.principal
      const same = cases.filter(c => JSON.stringify(c.principal) === JSON.stringify(principal))
      const got = await e.checkMany(
        principal,
        same.map(c => ({ action: c.action, resource: c.resource })),
        {},
      )
      expect(got.map(d => d.allow)).toEqual(same.map(c => c.expect.allow))
    })
  })

  describe(`${name}: spec/vectors/authz/plan.json`, () => {
    const engine = Promise.resolve().then(() => makeEngine(plan.policy))
    for (const c of plan.cases) {
      it(c.name, async () => {
        const e = await engine
        if (c.unsupported?.includes(options.engine)) {
          // By name: the test and the adapter can load different copies of the class.
          await expect(e.plan(c.principal, c.action, c.kind, c.context)).rejects.toMatchObject({
            name: UnsupportedPlanError.name,
          })
          return
        }
        const got = await e.plan(c.principal, c.action, c.kind, c.context)
        if (c.expect.plan !== 'condition') expect(planKind(got)).toBe(c.expect.plan)
        const matches = c.resources.filter(r => evaluatePlan(got, r)).map(r => r.id)
        expect(matches).toEqual(c.expect.matches)
      })
    }
  })
}

export interface ClaimsCase {
  name: string
  idp: string
  config?: Record<string, unknown>
  claims: Record<string, unknown>
  expect: Principal
}

/**
 * Runs the `claims` vectors of one IdP against a claim mapper (SPEC 11.8). `map` gets the raw
 * claims and the `config` of the case.
 */
export function claimsVectors(
  idp: string,
  map: (claims: Record<string, unknown>, config: Record<string, unknown>) => Principal,
): void {
  const doc = authzVectors<{ cases: ClaimsCase[] }>('claims')
  const cases = doc.cases.filter(c => c.idp === idp)
  describe(`${idp}: spec/vectors/authz/claims.json`, () => {
    it('has cases', () => expect(cases.length).toBeGreaterThan(0))
    for (const c of cases) it(c.name, () => expect(map(c.claims, c.config ?? {})).toEqual(c.expect))
  })
}

/** The parts of an authz store (SPEC 11.10) that the store contract tests. */
export interface StoreUnderTest {
  grantsFor(subject: string): Promise<Grant[]>
  grant(grant: Grant, audit?: AuditInputLike): Promise<void>
  revoke(grant: Grant, audit?: AuditInputLike): Promise<void>
  list(): Promise<Grant[]>
  roles(): Promise<Record<string, { permissions: string[]; description?: string }>>
  putRole(
    name: string,
    role: { permissions: string[]; description?: string },
    audit?: AuditInputLike,
  ): Promise<void>
  deleteRole(name: string, audit?: AuditInputLike): Promise<void>
  auditLog(): Promise<
    {
      seq: number
      action: string
      environment: string
      before?: unknown
      after?: unknown
      actor: { id: string }
    }[]
  >
}

interface AuditInputLike {
  actor: { id: string; name?: string }
  source: 'dashboard' | 'api' | 'cli' | 'code' | 'worker' | 'external'
  reason?: string
}

/**
 * The authz store contract (SPEC 11.10): grants, roles and the audit chain. `makeStore` gives a
 * new, empty store each time. `verify` checks the hash chain (`verifyAuthzAuditChain`).
 */
export function authzStoreContract(
  name: string,
  makeStore: () => Promise<StoreUnderTest>,
  verify: (entries: never[]) => Promise<{ valid: boolean }>,
): void {
  const by: AuditInputLike = {
    actor: { id: 'user:1', name: 'Ana' },
    source: 'dashboard',
    reason: 'test',
  }
  const g = (over: Partial<Grant> = {}): Grant => ({ subject: 'u1', role: 'viewer', ...over })

  describe(`${name}: authz store contract`, () => {
    it('keeps grants of each scope, and gives them by subject', async () => {
      const store = await makeStore()
      await store.grant(g(), by)
      await store.grant(g({ tenant: 't1', role: 'admin' }), by)
      await store.grant(g({ resource: { kind: 'invoice', id: 'i1' }, effect: 'deny' }), by)
      await store.grant(g({ subject: 'u2' }), by)
      const got = await store.grantsFor('u1')
      expect(got).toHaveLength(3)
      expect(got).toContainEqual(expect.objectContaining({ role: 'admin', tenant: 't1' }))
      expect(got).toContainEqual(
        expect.objectContaining({ effect: 'deny', resource: { kind: 'invoice', id: 'i1' } }),
      )
      expect(await store.list()).toHaveLength(4)
    })

    it('does not keep the same grant twice, and revokes one grant', async () => {
      const store = await makeStore()
      await store.grant(g(), by)
      await store.grant({ ...g(), effect: 'allow' }, by)
      await store.grant(g({ tenant: 't1' }), by)
      expect(await store.grantsFor('u1')).toHaveLength(2)
      await store.revoke(g(), by)
      expect(await store.grantsFor('u1')).toEqual([expect.objectContaining({ tenant: 't1' })])
    })

    it('keeps, changes and deletes roles', async () => {
      const store = await makeStore()
      await store.putRole('auditor', { permissions: ['invoice.read'] }, by)
      await store.putRole(
        'auditor',
        { permissions: ['invoice.read', 'audit.*'], description: 'Reads' },
        by,
      )
      await store.putRole('ops', { permissions: ['*'] }, by)
      expect(await store.roles()).toEqual({
        auditor: { permissions: ['invoice.read', 'audit.*'], description: 'Reads' },
        ops: { permissions: ['*'] },
      })
      await store.deleteRole('ops', by)
      expect(Object.keys(await store.roles())).toEqual(['auditor'])
    })

    it('writes one audit entry for each change, in a valid chain', async () => {
      const store = await makeStore()
      await store.putRole('auditor', { permissions: ['invoice.read'] }, by)
      await store.putRole('auditor', { permissions: ['audit.*'] }, by)
      await store.grant(g({ role: 'auditor' }), by)
      await store.grant(g({ role: 'auditor' }), by)
      await store.revoke(g({ role: 'auditor' }), by)
      await store.revoke(g({ role: 'auditor' }), by)
      await store.deleteRole('auditor', by)
      const log = await store.auditLog()
      expect(log.map(e => e.action)).toEqual([
        'authz.role.create',
        'authz.role.update',
        'authz.grant.create',
        'authz.grant.delete',
        'authz.role.delete',
      ])
      expect(log.every(e => e.environment === 'authz' && e.actor.id === 'user:1')).toBe(true)
      expect(log[2]!.after).toEqual({ subject: 'u1', role: 'auditor', effect: 'allow' })
      expect(log[1]!.before).toEqual({ name: 'auditor', permissions: ['invoice.read'] })
      expect(await verify(log as never[])).toEqual({ valid: true })
    })

    it('gives a gapless, valid chain under concurrent changes', async () => {
      const store = await makeStore()
      await Promise.all(
        Array.from({ length: 8 }, (_, i) => store.grant(g({ subject: `c${i}` }), by)),
      )
      const log = await store.auditLog()
      expect(log.map(e => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
      expect(await verify(log as never[])).toEqual({ valid: true })
      expect(await store.list()).toHaveLength(8)
    })
  })
}

/** A plan to run against stored rows, with the ids it must match (A7). */
export interface FilterCase {
  name: string
  plan: QueryPlan
  resources: Resource[]
  matches: string[]
}

const FILTER_ROWS: Resource[] = [
  {
    kind: 'item',
    id: 'a',
    tenant: 't1',
    attributes: { ownerId: 'u1', amount: 5, team: 'blue', archived: false, visibility: 'public' },
  },
  {
    kind: 'item',
    id: 'b',
    tenant: 't2',
    attributes: { ownerId: 'u2', amount: 50, team: 'red', archived: true },
  },
  { kind: 'item', id: 'c', attributes: { amount: 500 } },
  { kind: 'item', id: 'd', tenant: 't1', attributes: {} },
]

const ref = (path: string) => ({ ref: path })

/**
 * The filter cases: the plans of `spec/vectors/authz/plan.json` (from the reference plan of the
 * core), and plans that test the null rules of SPEC 11.3 (a missing value is null, and `not`,
 * `ne` and `in` with null). Each resource has the columns `id`, `tenant` and the attributes
 * `ownerId`, `amount` (a number), `team`, `archived` (a boolean) and `visibility`.
 */
export function filterCases(reference: (c: PlanCase, policy: Policy) => QueryPlan): FilterCase[] {
  const vectors = authzVectors<{ policy: Policy; cases: PlanCase[] }>('plan')
  const nulls: [string, QueryPlan][] = [
    [
      'not equal to a value: null rows match',
      { condition: { ne: [ref('resource.attributes.ownerId'), 'u1'] } },
    ],
    [
      'not (equal to a value): null rows match',
      { condition: { not: { eq: [ref('resource.attributes.ownerId'), 'u1'] } } },
    ],
    ['equal to null', { condition: { eq: [ref('resource.tenant'), null] } }],
    ['not equal to null', { condition: { ne: [null, ref('resource.tenant')] } }],
    [
      'in a list with null',
      { condition: { in: [ref('resource.attributes.team'), ['red', null]] } },
    ],
    [
      'not in a list with null',
      { condition: { not: { in: [ref('resource.attributes.team'), ['red', null]] } } },
    ],
    ['not in a list', { condition: { not: { in: [ref('resource.attributes.team'), ['red']] } } }],
    ['in an empty list', { condition: { in: [ref('resource.attributes.team'), []] } }],
    ['a number on the left', { condition: { lt: [10, ref('resource.attributes.amount')] } }],
    [
      'not greater than: null rows match',
      { condition: { not: { gt: [ref('resource.attributes.amount'), 10] } } },
    ],
    ['a boolean', { condition: { eq: [ref('resource.attributes.archived'), false] } }],
    [
      'and, or',
      {
        condition: {
          or: [
            {
              and: [
                { eq: [ref('resource.tenant'), 't1'] },
                { gte: [ref('resource.attributes.amount'), 5] },
              ],
            },
            { eq: [ref('resource.id'), 'c'] },
          ],
        },
      },
    ],
    ['always', 'always'],
    ['never', 'never'],
  ]
  const expected = (plan: QueryPlan) =>
    FILTER_ROWS.filter(r => evaluatePlan(plan, r)).map(r => r.id!)
  return [
    ...vectors.cases.map(c => ({
      name: `plan.json: ${c.name}`,
      plan: reference(c, vectors.policy),
      resources: c.resources,
      matches: c.expect.matches,
    })),
    ...nulls.map(([name, plan]) => ({
      name,
      plan,
      resources: FILTER_ROWS,
      matches: expected(plan),
    })),
  ]
}

/**
 * Runs the filter cases against a database. `run` stores the resources (a new table content
 * for each case), runs the plan as a filter, and gives the ids of the rows that match.
 */
export function filterContract(
  name: string,
  reference: (c: PlanCase, policy: Policy) => QueryPlan,
  run: (plan: QueryPlan, resources: Resource[]) => Promise<string[]>,
): void {
  describe(`${name}: query plan filters`, () => {
    for (const c of filterCases(reference)) {
      it(c.name, async () => {
        expect([...(await run(c.plan, c.resources))].sort()).toEqual([...c.matches].sort())
      })
    }
  })
}

/** One request that a scripted fetch expects, and its answer. */
export interface FetchStep {
  method: string
  /** The path and the query, for example `/api/v2/users?page=0`. */
  path: string
  /** The JSON body that the request must have, when it has one. */
  body?: unknown
  /** The `authorization` header, when it is not the one of the script. `null` is no header. */
  authorization?: string | null
  status?: number
  response?: unknown
}

/**
 * A fetch that checks each request against a script, in order, and gives the scripted answer.
 * Each request must have the `authorization` header, with the credential of the adapter.
 * `done()` checks that all the steps were used. For the directory adapters (A12).
 */
export function scriptedFetch(authorization: string, steps: FetchStep[]) {
  const queue = [...steps]
  const fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input))
    const step = queue.shift()
    const got = {
      method: init.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      authorization: new Headers(init.headers).get('authorization'),
    }
    expect(got).toEqual({
      method: step?.method,
      path: step?.path,
      authorization: step?.authorization === undefined ? authorization : step.authorization,
    })
    if (step!.body !== undefined) expect(JSON.parse(String(init.body))).toEqual(step!.body)
    const status = step!.status ?? 200
    return new Response(
      status === 204 || step!.response === undefined ? null : JSON.stringify(step!.response),
      {
        status,
        headers: { 'content-type': 'application/json' },
      },
    )
  }
  return { fetch, done: () => expect(queue).toEqual([]) }
}
