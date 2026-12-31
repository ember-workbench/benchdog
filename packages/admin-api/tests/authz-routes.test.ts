import { MemoryGrantStore } from '@benchdog-ts/authz'
import type { DirectoryAdapter } from '@benchdog-ts/authz'
import { AUTHZ_ADMIN_POLICY } from '@benchdog-ts/authz-tests/admin'
import { contractOptions } from '@benchdog-ts/api-tests/fixture'
import { describe, expect, it } from 'vitest'

import { authzAdmin } from '../src/authz.js'
import { createAdminApi } from '../src/index.js'

// Tests of the authz admin routes that the contract suites do not reach. They fix the
// permission checks, the error codes and the audit entries.
const setup = (options: { protected?: boolean; directory?: DirectoryAdapter } = {}) => {
  const store = new MemoryGrantStore()
  const handle = createAdminApi({
    ...contractOptions(),
    authz: authzAdmin({ store, policy: AUTHZ_ADMIN_POLICY, ...options }),
  })
  const call = async (
    method: string,
    path: string,
    user?: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const r = await handle(
      new Request(`http://x${path}`, {
        method,
        headers: {
          ...(user ? { authorization: `Bearer ${user}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        ...(body === undefined || method === 'GET' ? {} : { body: JSON.stringify(body) }),
      }),
    )
    const text = await r.text()
    return { status: r.status, body: (text ? JSON.parse(text) : null) as Record<string, never> }
  }
  return { store, call }
}

const grant = { subject: 'u1', role: 'viewer' }

describe('authz admin routes: sign-in and permission', () => {
  it('gives 401 with a code when nobody is signed in, for a read and for a write', async () => {
    const { call } = setup()
    for (const [method, path] of [
      ['GET', '/authz/me'],
      ['GET', '/authz/grants'],
      ['POST', '/authz/grants'],
      ['GET', '/authz/audit'],
      ['GET', '/authz/approvals'],
      ['POST', '/authz/explain'],
      ['GET', '/authz/subjects/u1/effective'],
    ] as const) {
      const r = await call(method, path, undefined, method === 'POST' ? {} : undefined)
      expect(r.status, path).toBe(401)
      expect(r.body.code).toBe('UNAUTHENTICATED')
    }
  })

  it('gives 403 FORBIDDEN with the permission name when the user may not write', async () => {
    const { call } = setup()
    const reason = 'r'
    const cases = [
      ['PUT', '/authz/roles/x', { permissions: ['a.b'], reason }, 'authz.role.write'],
      ['DELETE', '/authz/roles/x', { reason }, 'authz.role.write'],
      ['POST', '/authz/grants', { grant, reason }, 'authz.grant.write'],
      ['POST', '/authz/grants/revoke', { grant, reason }, 'authz.grant.write'],
      ['POST', '/authz/approvals/a/approve', { reason }, 'authz.approve'],
    ] as const
    for (const [method, path, body, permission] of cases) {
      const r = await call(method, path, 'val', body)
      expect(r.status, path).toBe(403)
      expect(r.body.title).toBe(`This needs ${permission}`)
    }
  })

  it('gives the dashboard permissions of the user for each environment, sorted', async () => {
    const { call } = setup()
    const r = await call('GET', '/authz/me', 'alice')
    expect(r.status).toBe(200)
    const lists = Object.values(r.body.permissions) as string[][]
    expect(lists.length).toBeGreaterThan(0)
    for (const list of lists) expect(list).toEqual([...list].sort())
    expect(lists.some(list => list.includes('authz.role.write'))).toBe(true)
    const viewer = await call('GET', '/authz/me', 'val')
    const all = Object.values(viewer.body.permissions) as string[][]
    expect(all.some(list => list.includes('authz.role.write'))).toBe(false)
  })

  it('gives 404 for a route that does not exist, and for a method that a route lacks', async () => {
    const { call } = setup()
    const r = await call('GET', '/authz/nothing', 'alice')
    expect(r.status).toBe(404)
    expect(r.body.title).toBe('No route for GET /authz/nothing')
    expect((await call('PATCH', '/authz/roles/x', 'alice')).body.title).toBe(
      'No route for PATCH /authz/roles/x',
    )
    expect((await call('GET', '/authz/approvals/a/approve', 'alice')).status).toBe(404)
  })
})

describe('authz admin routes: users with no directory', () => {
  it('lists the subjects of the grants, sorted, and gives 404 for a user route', async () => {
    const { call } = setup()
    for (const subject of ['zed', 'amy', 'zed']) {
      await call('POST', '/authz/grants', 'alice', {
        grant: { subject, role: 'viewer' },
        reason: 'r',
      })
    }
    expect((await call('GET', '/authz/users', 'val')).body).toEqual({
      users: [{ id: 'amy' }, { id: 'zed' }],
    })
    const r = await call('GET', '/authz/users/amy', 'alice')
    expect(r.status).toBe(404)
    expect(r.body.title).toBe('The host has no directory adapter')
  })

  it('uses the listUsers option when it is there', async () => {
    const handle = createAdminApi({
      ...contractOptions(),
      authz: authzAdmin({
        store: new MemoryGrantStore(),
        policy: AUTHZ_ADMIN_POLICY,
        listUsers: () => [{ id: 'x', name: 'X' }],
      }),
    })
    const r = await handle(
      new Request('http://x/authz/users', { headers: { authorization: 'Bearer val' } }),
    )
    expect(await r.json()).toEqual({ users: [{ id: 'x', name: 'X' }] })
  })
})

describe('authz admin routes: directory', () => {
  const calls: string[] = []
  const directory: DirectoryAdapter = {
    list: async query => (calls.push(`list ${JSON.stringify(query ?? {})}`), { users: [] }),
    get: async id => (id === 'u1' ? { id } : null),
    invite: async input => (calls.push(`invite ${JSON.stringify(input)}`), { id: 'new' }),
    block: async id => void calls.push(`block ${id}`),
    unblock: async id => void calls.push(`unblock ${id}`),
    remove: async id => void calls.push(`remove ${id}`),
    setIdpRoles: async (id, roles, tenant) =>
      void calls.push(`roles ${id} ${roles.join(',')} ${tenant ?? '-'}`),
  }

  it('passes the query and the cursor to the list, and nothing when they are empty', async () => {
    const { call } = setup({ directory })
    calls.length = 0
    await call('GET', '/authz/users?q=a&cursor=c', 'val')
    await call('GET', '/authz/users', 'val')
    expect(calls).toEqual(['list {"query":"a","cursor":"c"}', 'list {}'])
  })

  it('keeps only the text roles of an invite, and passes the optional fields', async () => {
    const { call } = setup({ directory })
    calls.length = 0
    const r = await call('POST', '/authz/users/invite', 'alice', {
      email: 'a@b.c',
      name: 'A',
      tenant: 't',
      roles: ['viewer', 3, ''],
      reason: 'r',
    })
    expect(r.status).toBe(201)
    expect(calls).toEqual(['invite {"email":"a@b.c","name":"A","tenant":"t","roles":["viewer"]}'])
    calls.length = 0
    await call('POST', '/authz/users/invite', 'alice', { email: 'a@b.c', reason: 'r' })
    expect(calls).toEqual(['invite {"email":"a@b.c"}'])
  })

  it('checks the body of a user change: reason, roles list, and the tenant', async () => {
    const { call } = setup({ directory })
    calls.length = 0
    expect((await call('POST', '/authz/users/u1/block', 'alice', {})).status).toBe(422)
    expect(
      (await call('PUT', '/authz/users/u1/idp-roles', 'alice', { roles: 'x', reason: 'r' })).status,
    ).toBe(422)
    expect(
      (await call('PUT', '/authz/users/u1/idp-roles', 'alice', { roles: [1], reason: 'r' })).status,
    ).toBe(422)
    const ok = await call('PUT', '/authz/users/u1/idp-roles', 'alice', {
      roles: ['a', 'b'],
      tenant: 'prod',
      reason: 'r',
    })
    expect(ok.body).toEqual({ id: 'u1', roles: ['a', 'b'] })
    expect(calls).toEqual(['roles u1 a,b prod'])
  })

  it('decodes the id, reads "invite" as a user only for a method other than GET, and falls through', async () => {
    const { call } = setup({ directory })
    expect((await call('GET', '/authz/users/invite', 'alice')).status).toBe(422)
    expect((await call('GET', '/authz/users/u1/block', 'alice', { reason: 'r' })).status).toBe(422)
    expect((await call('PATCH', '/authz/users/u1', 'alice', { reason: 'r' })).status).toBe(404)
    expect((await call('POST', '/authz/users/u1', 'alice', { reason: 'r' })).status).toBe(404)
    expect((await call('GET', '/authz/users/%75%31', 'val')).body).toEqual({ id: 'u1' })
  })

  it('needs sign-in before the user routes, and does not change a user without a role', async () => {
    const { call } = setup({ directory })
    expect((await call('GET', '/authz/users/u1')).status).toBe(401)
    expect((await call('DELETE', '/authz/users/u1', undefined, { reason: 'r' })).status).toBe(401)
    expect((await call('DELETE', '/authz/users/u1', 'val', { reason: 'r' })).status).toBe(403)
  })
})

describe('authz admin routes: reads', () => {
  it('lists the roles of the code and of the store', async () => {
    const { call } = setup()
    await call('PUT', '/authz/roles/extra', 'alice', { permissions: ['a.b'], reason: 'r' })
    const r = await call('GET', '/authz/roles', 'val')
    expect(Object.keys(r.body.code).sort()).toEqual(['accountant', 'viewer'])
    expect(Object.keys(r.body.store)).toEqual(['extra'])
    expect(Object.keys(r.body.roles).sort()).toEqual(['accountant', 'extra', 'viewer'])
  })

  it('filters the grants by subject', async () => {
    const { call } = setup()
    await call('POST', '/authz/grants', 'alice', { grant, reason: 'r' })
    await call('POST', '/authz/grants', 'alice', {
      grant: { subject: 'u2', role: 'viewer' },
      reason: 'r',
    })
    expect((await call('GET', '/authz/grants', 'val')).body.grants).toHaveLength(2)
    expect((await call('GET', '/authz/grants?subject=u2', 'val')).body.grants).toHaveLength(1)
  })

  it('gives the effective permissions with a tenant, and with a resource kind and id', async () => {
    const { call } = setup()
    await call('POST', '/authz/grants', 'alice', {
      grant: { subject: 'u1', role: 'viewer', tenant: 't1' },
      reason: 'r',
    })
    const withTenant = await call('GET', '/authz/subjects/u1/effective?tenant=t1', 'val')
    expect(withTenant.body).toMatchObject({ subject: 'u1', tenant: 't1', roles: ['viewer'] })
    expect(withTenant.body.permissions).toEqual(['invoice.read'])
    const other = await call(
      'GET',
      '/authz/subjects/u1/effective?tenant=t2&kind=invoice&id=1',
      'val',
    )
    expect(other.body.roles).toEqual([])
    expect('tenant' in (await call('GET', '/authz/subjects/u1/effective', 'val')).body).toBe(false)
    expect((await call('GET', '/authz/subjects/u%31/effective', 'val')).body.subject).toBe('u1')
  })

  it('checks the explain body', async () => {
    const { call } = setup()
    expect((await call('POST', '/authz/explain', 'val', { action: 'a' })).status).toBe(422)
    expect((await call('POST', '/authz/explain', 'val', { subject: 's' })).status).toBe(422)
    expect(
      (await call('POST', '/authz/explain', 'val', { subject: 's', action: 'a' })).status,
    ).toBe(422)
    expect(
      (
        await call('POST', '/authz/explain', 'val', {
          subject: 's',
          action: 'a',
          resource: { kind: 'x', attributes: [] },
        })
      ).status,
    ).toBe(422)
    const ok = await call('POST', '/authz/explain', 'val', {
      subject: 's',
      action: 'read',
      resource: { kind: 'invoice', id: '1', tenant: 't' },
    })
    expect(ok.status).toBe(200)
    expect(ok.body.allow).toBe(false)
  })

  it('uses the principal of the host for the effective and explain routes', async () => {
    const handle = createAdminApi({
      ...contractOptions(),
      authz: authzAdmin({
        store: new MemoryGrantStore(),
        policy: AUTHZ_ADMIN_POLICY,
        principalFor: subject => ({ id: subject, kind: 'user', roles: ['viewer'], attributes: {} }),
      }),
    })
    const r = await handle(
      new Request('http://x/authz/subjects/s/effective', {
        headers: { authorization: 'Bearer val' },
      }),
    )
    expect(((await r.json()) as { roles: string[] }).roles).toEqual(['viewer'])
  })
})

describe('authz admin routes: grants and roles', () => {
  it('checks the grant body', async () => {
    const { call } = setup()
    const post = (g: unknown, path = '/authz/grants') =>
      call('POST', path, 'alice', { grant: g, reason: 'r' })
    for (const bad of [
      null,
      'x',
      {},
      { subject: 's' },
      { subject: 's', role: 'viewer', effect: 'maybe' },
      { subject: 's', role: 'viewer', tenant: '' },
      { subject: 's', role: 'viewer', resource: {} },
      { subject: 's', role: 'viewer', resource: { kind: 'k' } },
    ]) {
      const r = await post(bad)
      expect(r.status, JSON.stringify(bad)).toBe(422)
    }
    const ok = await post({
      subject: 's',
      role: 'viewer',
      effect: 'deny',
      tenant: 't',
      resource: { kind: 'k', id: 'i', extra: 1 },
    })
    expect(ok.status).toBe(201)
    expect(ok.body.grant).toEqual({
      subject: 's',
      role: 'viewer',
      effect: 'deny',
      tenant: 't',
      resource: { kind: 'k', id: 'i' },
    })
    expect((await post({ subject: 's', role: 'viewer' })).body.grant).toMatchObject({
      effect: 'allow',
    })
  })

  it('gives 200 for a grant that exists, and 201 for a new one', async () => {
    const { call } = setup()
    const body = { grant, reason: 'r' }
    expect((await call('POST', '/authz/grants', 'alice', body)).status).toBe(201)
    expect((await call('POST', '/authz/grants', 'alice', body)).status).toBe(200)
  })

  it('checks the role body and the reason', async () => {
    const { call } = setup()
    const put = (body: unknown) => call('PUT', '/authz/roles/r', 'alice', body)
    expect((await put({ permissions: 'x', reason: 'r' })).status).toBe(422)
    expect((await put({ permissions: ['a.b'], description: 1, reason: 'r' })).status).toBe(422)
    expect((await put({ permissions: ['a.b'], reason: ' ' })).status).toBe(422)
    expect((await put({ permissions: ['a.b'], reason: 'x'.repeat(1001) })).status).toBe(422)
    expect((await put({ permissions: ['a.b'], reason: 7 })).status).toBe(422)
    const ok = await put({ permissions: ['*', 'a.*'], description: 'd', reason: 'r' })
    expect(ok.body).toEqual({ name: 'r', permissions: ['*', 'a.*'], description: 'd' })
  })

  it('gives 422 for a body that is not a JSON object', async () => {
    const { call } = setup()
    for (const body of [[], 'text', null]) {
      const r = await call('PUT', '/authz/roles/r', 'alice', body)
      expect(r.status).toBe(422)
      expect(r.body.title).toBe('The body must be a JSON object')
    }
    const raw = await createAdminApi({
      ...contractOptions(),
      authz: authzAdmin({ store: new MemoryGrantStore(), policy: AUTHZ_ADMIN_POLICY }),
    })(
      new Request('http://x/authz/roles/r', {
        method: 'PUT',
        headers: { authorization: 'Bearer alice' },
        body: '{',
      }),
    )
    expect(raw.status).toBe(422)
  })
})

describe('authz admin routes: audit entries and approvals', () => {
  it('records the actor, the source and the reason of a change', async () => {
    const { call } = setup()
    const sources = [undefined, 'dashboard', 'cli', 'other']
    for (const source of sources)
      await call(
        'POST',
        '/authz/grants',
        'alice',
        { grant: { subject: `s-${source}`, role: 'viewer' }, reason: `why ${source}` },
        source ? { 'x-benchdog-source': source } : {},
      )
    const audit = await call('GET', '/authz/audit', 'val')
    const entries = audit.body.entries as {
      actor: { id: string }
      source: string
      reason: string
    }[]
    expect(entries.map(e => e.source)).toEqual(['api', 'dashboard', 'cli', 'api'])
    expect(entries.map(e => e.reason)).toEqual(sources.map(s => `why ${s}`))
    expect(entries.every(e => e.actor.id === 'alice')).toBe(true)
  })

  it('finds an audit entry that changed after the write', async () => {
    const { call, store } = setup()
    await call('POST', '/authz/grants', 'alice', { grant, reason: 'first' })
    await call('PUT', '/authz/roles/ops', 'alice', { permissions: ['a.b'], reason: 'second' })
    expect((await call('GET', '/authz/audit', 'val')).body.chain).toEqual({ valid: true })

    const [first, second] = await store.auditLog()
    store.auditLog = async () => [{ ...first!, actor: { id: 'mallory' } }, second!]
    expect((await call('GET', '/authz/audit', 'val')).body.chain).toEqual({
      valid: false,
      seq: 1,
      error: 'HASH_MISMATCH',
    })
  })

  it('lists the approvals, with a filter by state', async () => {
    const { call } = setup({ protected: true })
    const asked = await call('POST', '/authz/grants', 'alice', { grant, reason: 'ask' })
    expect(asked.status).toBe(202)
    expect(asked.body).toMatchObject({
      state: 'pending',
      requestedBy: 'alice',
      reason: 'ask',
      decidedBy: null,
      change: { kind: 'grant', grant: { subject: 'u1', role: 'viewer', effect: 'allow' } },
    })
    expect((await call('GET', '/authz/approvals', 'val')).body.approvals).toHaveLength(1)
    expect(
      (await call('GET', '/authz/approvals?state=pending', 'val')).body.approvals,
    ).toHaveLength(1)
    expect(
      (await call('GET', '/authz/approvals?state=applied', 'val')).body.approvals,
    ).toHaveLength(0)
  })

  it('refuses a decision with no reason, for an unknown request, and by the same person', async () => {
    const { call } = setup({ protected: true })
    const asked = await call('POST', '/authz/grants', 'alice', { grant, reason: 'ask' })
    const id = asked.body.id as string
    expect((await call('POST', `/authz/approvals/${id}/approve`, 'amy', {})).status).toBe(422)
    const none = await call('POST', '/authz/approvals/nope/approve', 'amy', { reason: 'r' })
    expect(none.status).toBe(404)
    expect(none.body.title).toBe('No such approval request')
    const same = await call('POST', `/authz/approvals/${id}/approve`, 'alice', { reason: 'r' })
    expect(same.status).toBe(403)
    expect(same.body.title).toBe('A second person must decide')
  })

  it('applies an approved change with the audit entry of the requester', async () => {
    const { call } = setup({ protected: true })
    const asked = await call('POST', '/authz/grants', 'alice', { grant, reason: 'ask' })
    const done = await call('POST', `/authz/approvals/${asked.body.id}/approve`, 'amy', {
      reason: 'ok',
    })
    expect(done.body).toMatchObject({ state: 'applied', decidedBy: 'amy', decisionReason: 'ok' })
    const entries = (await call('GET', '/authz/audit', 'val')).body.entries as {
      actor: { id: string }
      source: string
      reason: string
    }[]
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      actor: { id: 'alice' },
      source: 'api',
      reason: 'ask (approved by amy: ok)',
    })
  })

  it('keeps a protected role change and a revoke as requests, and does not change the store', async () => {
    const { call, store } = setup({ protected: true })
    await store.grant(
      { subject: 'u1', role: 'viewer', effect: 'allow' },
      {
        actor: { id: 'x' },
        source: 'api',
        reason: 'seed',
      },
    )
    const put = await call('PUT', '/authz/roles/r', 'alice', { permissions: ['a.b'], reason: 'r' })
    const del = await call('DELETE', '/authz/roles/r', 'alice', { reason: 'r' })
    const rev = await call('POST', '/authz/grants/revoke', 'alice', { grant, reason: 'r' })
    expect([put.status, del.status, rev.status]).toEqual([202, 404, 202])
    expect(Object.keys(await store.roles())).toEqual([])
    expect(await store.list()).toHaveLength(1)
  })
})
