import { scriptedFetch } from '@benchdog-ts/authz-tests'
import { describe, expect, it } from 'vitest'

import { clerkDirectory } from '../src/index.js'

const user = {
  id: 'user_1',
  first_name: 'Ana',
  last_name: 'Li',
  banned: false,
  primary_email_address_id: 'e1',
  email_addresses: [{ id: 'e1', email_address: 'ana@x.com' }],
}

describe('clerkDirectory (Clerk Backend API)', () => {
  it('lists and gets users', async () => {
    const s = scriptedFetch('Bearer sk_test', [
      { method: 'GET', path: '/v1/users?limit=50&offset=0&query=ana', response: [user] },
      { method: 'GET', path: '/v1/users/user_1', response: { ...user, banned: true } },
      { method: 'GET', path: '/v1/users/user_9', status: 404, response: { errors: [] } },
    ])
    const dir = clerkDirectory({ secretKey: 'sk_test', fetch: s.fetch })
    expect(await dir.list({ query: 'ana' })).toEqual({
      users: [{ id: 'user_1', email: 'ana@x.com', name: 'Ana Li', blocked: false }],
    })
    expect(await dir.get('user_1')).toMatchObject({ blocked: true })
    expect(await dir.get('user_9')).toBeNull()
    s.done()
  })

  it('invites to the app or to an organization, bans, unbans, removes and sets the org role', async () => {
    const s = scriptedFetch('Bearer sk_test', [
      {
        method: 'POST',
        path: '/v1/invitations',
        body: { email_address: 'bo@x.com' },
        response: { id: 'inv_1' },
      },
      {
        method: 'POST',
        path: '/v1/organizations/org_1/invitations',
        body: { email_address: 'cy@x.com', role: 'org:admin' },
        response: { id: 'orginv_1' },
      },
      { method: 'POST', path: '/v1/users/user_1/ban', response: user },
      { method: 'POST', path: '/v1/users/user_1/unban', response: user },
      {
        method: 'PATCH',
        path: '/v1/organizations/org_1/memberships/user_1',
        body: { role: 'org:viewer' },
        response: {},
      },
      { method: 'DELETE', path: '/v1/users/user_1', response: { deleted: true } },
    ])
    const dir = clerkDirectory({ secretKey: 'sk_test', fetch: s.fetch })
    expect(await dir.invite({ email: 'bo@x.com' })).toEqual({})
    await dir.invite({ email: 'cy@x.com', tenant: 'org_1', roles: ['admin'] })
    await dir.block('user_1')
    await dir.unblock('user_1')
    await dir.setIdpRoles('user_1', ['viewer'], 'org_1')
    await dir.remove('user_1')
    s.done()
  })

  it('needs an organization for roles (one role for each membership)', async () => {
    const dir = clerkDirectory({
      secretKey: 'sk_test',
      fetch: scriptedFetch('Bearer sk_test', []).fetch,
    })
    await expect(dir.setIdpRoles('user_1', ['viewer'])).rejects.toThrow(/organization/)
    await expect(dir.setIdpRoles('user_1', ['a', 'b'], 'org_1')).rejects.toThrow(/one role/)
  })
})
