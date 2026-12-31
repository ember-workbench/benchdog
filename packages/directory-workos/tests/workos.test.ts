import { createHmac } from 'node:crypto'

import { MemoryGrantStore } from '@benchdog-ts/authz'
import { scriptedFetch } from '@benchdog-ts/authz-tests'
import { WorkOS } from '@workos-inc/node'
import { describe, expect, it } from 'vitest'

import { directorySyncWebhook, workosDirectory } from '../src/index.js'

describe('workosDirectory (WorkOS User Management)', () => {
  it('lists, gets, invites, deactivates, reactivates, sets the role and removes', async () => {
    const membership = { data: [{ id: 'om_1', organization_id: 'org_1', status: 'active' }] }
    const s = scriptedFetch('Bearer sk_test', [
      {
        method: 'GET',
        path: '/user_management/users?limit=50&email=ana%40x.com',
        response: {
          data: [{ id: 'user_1', email: 'ana@x.com', first_name: 'Ana' }],
          list_metadata: { after: 'user_1' },
        },
      },
      {
        method: 'GET',
        path: '/user_management/users/user_1',
        response: { id: 'user_1', email: 'ana@x.com' },
      },
      {
        method: 'POST',
        path: '/user_management/invitations',
        body: { email: 'bo@x.com', organization_id: 'org_1', role_slug: 'admin' },
        response: { id: 'inv_1' },
      },
      {
        method: 'GET',
        path: '/user_management/organization_memberships?user_id=user_1',
        response: membership,
      },
      {
        method: 'PUT',
        path: '/user_management/organization_memberships/om_1/deactivate',
        response: {},
      },
      {
        method: 'GET',
        path: '/user_management/organization_memberships?user_id=user_1',
        response: membership,
      },
      {
        method: 'PUT',
        path: '/user_management/organization_memberships/om_1/reactivate',
        response: {},
      },
      {
        method: 'GET',
        path: '/user_management/organization_memberships?user_id=user_1&organization_id=org_1',
        response: membership,
      },
      {
        method: 'PUT',
        path: '/user_management/organization_memberships/om_1',
        body: { role_slug: 'viewer' },
        response: {},
      },
      { method: 'DELETE', path: '/user_management/users/user_1', status: 204 },
    ])
    const dir = workosDirectory({ apiKey: 'sk_test', fetch: s.fetch })
    expect(await dir.list({ query: 'ana@x.com' })).toEqual({
      users: [{ id: 'user_1', email: 'ana@x.com', name: 'Ana' }],
      next: 'user_1',
    })
    expect(await dir.get('user_1')).toEqual({ id: 'user_1', email: 'ana@x.com' })
    expect(await dir.invite({ email: 'bo@x.com', tenant: 'org_1', roles: ['admin'] })).toEqual({})
    await dir.block('user_1')
    await dir.unblock('user_1')
    await dir.setIdpRoles('user_1', ['viewer'], 'org_1')
    await dir.remove('user_1')
    s.done()
  })
})

describe('directorySyncWebhook (WorkOS Directory Sync)', () => {
  const secret = 'whsec_test'
  const sign = (payload: string, t = Date.now()) =>
    `t=${t}, v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`
  const event = (name: string, data: unknown) =>
    JSON.stringify({ id: 'evt_1', event: name, data, created_at: new Date().toISOString() })
  const setup = () => {
    const store = new MemoryGrantStore()
    const handle = directorySyncWebhook({
      workos: new WorkOS('sk_test'),
      secret,
      store,
      groupRoles: { Finance: 'accountant' },
    })
    const post = (body: string, signature = sign(body)) =>
      handle(
        new Request('http://x/webhooks/workos', {
          method: 'POST',
          headers: { 'workos-signature': signature },
          body,
        }),
      )
    return { store, post }
  }
  const added = {
    directory_id: 'dir_1',
    organization_id: 'org_1',
    user: { id: 'du_1', email: 'ana@x.com' },
    group: { id: 'g1', name: 'Finance' },
  }

  it('grants the role of a group when a user joins it, and revokes it when the user leaves', async () => {
    const { store, post } = setup()
    expect((await post(event('dsync.group.user_added', added))).status).toBe(200)
    expect(await store.grantsFor('du_1')).toEqual([
      { subject: 'du_1', role: 'accountant', tenant: 'org_1' },
    ])
    expect((await store.auditLog())[0]).toMatchObject({
      actor: { id: 'scim:workos' },
      source: 'external',
    })
    await post(event('dsync.group.user_removed', added))
    expect(await store.grantsFor('du_1')).toEqual([])
  })

  it('revokes all the grants of a deleted user, and ignores a group with no role', async () => {
    const { store, post } = setup()
    await post(event('dsync.group.user_added', added))
    await post(event('dsync.group.user_added', { ...added, group: { id: 'g2', name: 'Other' } }))
    expect(await store.grantsFor('du_1')).toHaveLength(1)
    await post(
      event('dsync.user.deleted', { id: 'du_1', directory_id: 'dir_1', organization_id: 'org_1' }),
    )
    expect(await store.grantsFor('du_1')).toEqual([])
  })

  it('uses the subject of subjectOf, and a grant has no tenant when the event has none', async () => {
    const store = new MemoryGrantStore()
    const handle = directorySyncWebhook({
      workos: new WorkOS('sk_test'),
      secret,
      store,
      groupRoles: { Finance: 'accountant' },
      subjectOf: u => `email:${u.email}`,
    })
    const body = event('dsync.group.user_added', { user: added.user, group: added.group })
    await handle(
      new Request('http://x/w', {
        method: 'POST',
        headers: { 'workos-signature': sign(body) },
        body,
      }),
    )
    expect(await store.grantsFor('email:ana@x.com')).toStrictEqual([
      { subject: 'email:ana@x.com', role: 'accountant' },
    ])
  })

  it('ignores a removal with no role, an event with no user, and an unknown event', async () => {
    const { store, post } = setup()
    await post(event('dsync.group.user_added', added))
    const other = { ...added, group: { id: 'g2', name: 'Other' } }
    expect((await post(event('dsync.group.user_removed', other))).status).toBe(200)
    expect(
      (await post(event('dsync.group.user_removed', { ...added, user: undefined }))).status,
    ).toBe(200)
    expect(
      (await post(event('dsync.group.user_added', { ...added, user: undefined }))).status,
    ).toBe(200)
    expect((await post(event('dsync.user.deleted', { organization_id: 'org_1' }))).status).toBe(200)
    expect((await post(event('dsync.unknown', added))).status).toBe(200)
    expect(await store.grantsFor('du_1')).toHaveLength(1)
  })

  it('revokes only the grants of the organization of a deleted user', async () => {
    const { store, post } = setup()
    await post(event('dsync.group.user_added', added))
    await post(event('dsync.group.user_added', { ...added, organization_id: 'org_2' }))
    await post(event('dsync.user.deleted', { id: 'du_1', organization_id: 'org_1' }))
    expect(await store.grantsFor('du_1')).toEqual([
      { subject: 'du_1', role: 'accountant', tenant: 'org_2' },
    ])
  })

  it('refuses a request with no signature header (401)', async () => {
    const { store } = setup()
    const handle = directorySyncWebhook({
      workos: new WorkOS('sk_test'),
      secret,
      store,
      groupRoles: {},
    })
    const body = event('dsync.group.user_added', added)
    expect((await handle(new Request('http://x/w', { method: 'POST', body }))).status).toBe(401)
  })

  it('refuses a request with a bad signature (401), and changes nothing', async () => {
    const { store, post } = setup()
    const body = event('dsync.group.user_added', added)
    expect((await post(body, 't=1, v1=00')).status).toBe(401)
    expect(await store.list()).toEqual([])
  })

  it('does not call subjectOf for an event that it does not handle', async () => {
    const calls: string[] = []
    const store = new MemoryGrantStore()
    const handle = directorySyncWebhook({
      workos: new WorkOS('sk_test'),
      secret,
      store,
      groupRoles: { Finance: 'accountant' },
      subjectOf: u => {
        calls.push(u.id)
        throw new Error('subjectOf must not run')
      },
    })
    const body = event('dsync.group.updated', added)
    const request = new Request('http://x/w', {
      method: 'POST',
      headers: { 'workos-signature': sign(body) },
      body,
    })
    expect((await handle(request)).status).toBe(200)
    expect(calls).toEqual([])
  })

  it('reads the organization of the event first: a body with no data gives that TypeError', async () => {
    const { post } = setup()
    const noData = JSON.stringify({ event: 'dsync.group.user_added' })
    await expect(post(noData)).rejects.toThrow("reading 'organization_id'")
    await expect(post('null')).rejects.toThrow("Cannot destructure property 'data' of 'event'")
  })
})
