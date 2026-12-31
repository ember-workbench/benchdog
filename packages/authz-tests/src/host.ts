import { MemoryGrantStore, createAuthz, evaluatePlan, memoryEngine } from '@benchdog-ts/authz'
import type { Authz, Context, Grant, Policy, Principal, Resource } from '@benchdog-ts/authz'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * The fixture of the authz host contract. A host MUST set up these routes, with the `authz`,
 * the `principal` and the `context` of `authzHostFixture()`. The context comes from the
 * `x-freeze` header of the request:
 *
 * - `GET /me`: the principal on the request. 200 `{ "id": <principal id> }`, or 401.
 * - `GET /invoices/:id`: a check of `read` on the invoice of `fixture.invoice(id)`. 200
 *   `{ "id": <invoice id>, "by": <principal id> }`, or 401 or 403.
 * - `POST /invoices/:id/approve`: the same, with `approve`.
 * - `GET /invoices`: `scope` of `read` on `invoice`, then `fixture.list(plan)`. 200
 *   `{ "ids": [...] }`, or 401.
 *
 * 401 has the body `{ "error": "unauthenticated" }`. 403 has
 * `{ "error": "forbidden", "reason": <reason>, "policy"?: <policy> }`.
 */
export const AUTHZ_HOST_POLICY: Policy = {
  roles: {
    viewer: { permissions: ['invoice.read'] },
    approver: { permissions: ['invoice.read', 'invoice.approve'] },
  },
  rules: [
    {
      name: 'mfa-for-approve',
      effect: 'deny',
      permissions: ['invoice.approve'],
      when: { not: { in: ['mfa', { ref: 'principal.attributes.amr' }] } },
    },
    {
      name: 'owner-reads-own',
      effect: 'allow',
      permissions: ['invoice.read'],
      when: { eq: [{ ref: 'resource.attributes.ownerId' }, { ref: 'principal.id' }] },
    },
    {
      name: 'freeze',
      effect: 'deny',
      permissions: ['invoice.*'],
      when: { eq: [{ ref: 'context.freeze' }, true] },
    },
  ],
}

const USERS: Record<string, Principal> = {
  val: { id: 'val', kind: 'user', roles: ['viewer'], attributes: {} },
  olga: { id: 'olga', kind: 'user', roles: [], attributes: {} },
  amy: { id: 'amy', kind: 'user', roles: ['approver'], attributes: {} },
  mia: { id: 'mia', kind: 'user', roles: ['approver'], attributes: { amr: ['mfa'] } },
  broken: { id: 'broken', kind: 'user', roles: ['viewer'], attributes: {} },
}

const INVOICES: Resource[] = [
  { kind: 'invoice', id: 'i1', attributes: { ownerId: 'val' } },
  { kind: 'invoice', id: 'i2', attributes: { ownerId: 'olga' } },
  { kind: 'invoice', id: 'i3', attributes: { ownerId: 'zed' } },
]

/** A grant store that fails for the subject `broken`, to test that a failure denies. */
class FixtureGrants extends MemoryGrantStore {
  override async grantsFor(subject: string): Promise<Grant[]> {
    if (subject === 'broken') throw new Error('the grant store is down')
    return super.grantsFor(subject)
  }
}

export interface AuthzHostFixture {
  authz: Authz
  /** The principal for an `Authorization: Bearer <id>` header, or null. */
  principal(authorization: string | null | undefined): Principal | null
  /** The context for an `x-freeze` header: `1` is a freeze. */
  context(freeze: string | null | undefined): Context
  /** The invoice with this id, or a new one with no attributes. */
  invoice(id: string): Resource
  /** The ids of the fixture invoices that a plan allows. */
  list(plan: Parameters<typeof evaluatePlan>[0]): string[]
}

export function authzHostFixture(): AuthzHostFixture {
  const authz = createAuthz({
    engine: memoryEngine(AUTHZ_HOST_POLICY),
    grants: new FixtureGrants(),
  })
  return {
    authz,
    principal(authorization) {
      const id = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1]
      return id ? (USERS[id] ?? null) : null
    },
    context: freeze => ({ freeze: freeze === '1' }),
    invoice: id => INVOICES.find(i => i.id === id) ?? { kind: 'invoice', id, attributes: {} },
    list: plan => INVOICES.filter(i => evaluatePlan(plan, i)).map(i => i.id!),
  }
}

export interface AuthzHost {
  baseUrl: string
  close(): Promise<void>
}

/** The authz host contract (A5): 401, 403, the principal and the context of the request, and `scope`. */
export function authzHostContract(name: string, makeHost: () => Promise<AuthzHost>): void {
  describe(`${name}: authz host contract`, () => {
    let host: AuthzHost
    beforeAll(async () => {
      host = await makeHost()
    })
    afterAll(() => host.close())

    const call = async (
      method: string,
      path: string,
      user?: string,
      headers: Record<string, string> = {},
    ) => {
      const response = await fetch(`${host.baseUrl}${path}`, {
        method,
        headers: { ...headers, ...(user ? { authorization: `Bearer ${user}` } : {}) },
      })
      return { status: response.status, body: (await response.json()) as Record<string, unknown> }
    }

    it('gives 401 with no principal', async () => {
      expect(await call('GET', '/me')).toEqual({ status: 401, body: { error: 'unauthenticated' } })
      expect((await call('GET', '/invoices/i1')).status).toBe(401)
      expect((await call('GET', '/invoices/i1', 'nobody')).status).toBe(401)
      expect((await call('GET', '/invoices')).status).toBe(401)
    })

    it('puts the principal on the request', async () => {
      expect(await call('GET', '/me', 'val')).toEqual({ status: 200, body: { id: 'val' } })
    })

    it('allows a role', async () => {
      expect(await call('GET', '/invoices/i3', 'val')).toEqual({
        status: 200,
        body: { id: 'i3', by: 'val' },
      })
    })

    it('allows a rule on the resource attributes', async () => {
      expect(await call('GET', '/invoices/i2', 'olga')).toEqual({
        status: 200,
        body: { id: 'i2', by: 'olga' },
      })
    })

    it('gives 403 with the reason when nothing allows', async () => {
      expect(await call('GET', '/invoices/i3', 'olga')).toEqual({
        status: 403,
        body: { error: 'forbidden', reason: 'NO_MATCH' },
      })
    })

    it('gives 403 with the rule when a deny rule matches', async () => {
      expect(await call('POST', '/invoices/i1/approve', 'amy')).toEqual({
        status: 403,
        body: { error: 'forbidden', reason: 'DENY', policy: 'rule:mfa-for-approve' },
      })
      expect(await call('POST', '/invoices/i1/approve', 'mia')).toEqual({
        status: 200,
        body: { id: 'i1', by: 'mia' },
      })
    })

    it('denies when the authz check fails', async () => {
      expect(await call('GET', '/invoices/i1', 'broken')).toEqual({
        status: 403,
        body: { error: 'forbidden', reason: 'ERROR' },
      })
    })

    it('lists only what the principal can see (scope)', async () => {
      expect(await call('GET', '/invoices', 'val')).toEqual({
        status: 200,
        body: { ids: ['i1', 'i2', 'i3'] },
      })
      expect(await call('GET', '/invoices', 'olga')).toEqual({ status: 200, body: { ids: ['i2'] } })
    })

    it('gives the context of the request to the check and to the scope', async () => {
      const frozen = { 'x-freeze': '1' }
      expect(await call('GET', '/invoices/i1', 'val', frozen)).toEqual({
        status: 403,
        body: { error: 'forbidden', reason: 'DENY', policy: 'rule:freeze' },
      })
      expect(await call('GET', '/invoices', 'val', frozen)).toEqual({
        status: 200,
        body: { ids: [] },
      })
    })
  })
}
