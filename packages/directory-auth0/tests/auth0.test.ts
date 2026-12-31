import { scriptedFetch } from '@benchdog-ts/authz-tests'
import { describe, expect, it } from 'vitest'

import { auth0Directory } from '../src/index.js'

const token = {
  method: 'POST',
  path: '/oauth/token',
  authorization: null,
  body: {
    grant_type: 'client_credentials',
    client_id: 'cid',
    client_secret: 'sec',
    audience: 'https://acme.us.auth0.com/api/v2/',
  },
  response: { access_token: 'mgmt', expires_in: 86400 },
}
const make = (steps: Parameters<typeof scriptedFetch>[1]) => {
  const s = scriptedFetch('Bearer mgmt', [token, ...steps])
  const sent: [string, string][] = []
  return {
    s,
    sent,
    dir: auth0Directory({
      domain: 'acme.us.auth0.com',
      clientId: 'cid',
      clientSecret: 'sec',
      connection: 'Username-Password-Authentication',
      fetch: s.fetch,
      sendInvite: async (email, link) => void sent.push([email, link]),
    }),
  }
}

describe('auth0Directory (Auth0 Management API)', () => {
  it('lists users with a search, page by page, and gets one', async () => {
    const { s, dir } = make([
      {
        method: 'GET',
        path: '/api/v2/users?per_page=50&page=0&search_engine=v3&q=email%3A*ana*',
        response: [{ user_id: 'auth0|1', email: 'ana@x.com', name: 'Ana', blocked: false }],
      },
      {
        method: 'GET',
        path: '/api/v2/users/auth0%7C1',
        response: { user_id: 'auth0|1', email: 'ana@x.com', blocked: true },
      },
      {
        method: 'GET',
        path: '/api/v2/users/auth0%7C9',
        status: 404,
        response: { statusCode: 404 },
      },
    ])
    expect(await dir.list({ query: 'ana' })).toEqual({
      users: [{ id: 'auth0|1', email: 'ana@x.com', name: 'Ana', blocked: false }],
    })
    expect(await dir.get('auth0|1')).toEqual({ id: 'auth0|1', email: 'ana@x.com', blocked: true })
    expect(await dir.get('auth0|9')).toBeNull()
    s.done()
  })

  it('invites (a user and a password change ticket), blocks, unblocks and removes', async () => {
    const { s, sent, dir } = make([
      { method: 'POST', path: '/api/v2/users', response: { user_id: 'auth0|2' } },
      {
        method: 'POST',
        path: '/api/v2/tickets/password-change',
        body: { user_id: 'auth0|2' },
        response: { ticket: 'https://t' },
      },
      { method: 'PATCH', path: '/api/v2/users/auth0%7C2', body: { blocked: true }, response: {} },
      { method: 'PATCH', path: '/api/v2/users/auth0%7C2', body: { blocked: false }, response: {} },
      { method: 'DELETE', path: '/api/v2/users/auth0%7C2', status: 204 },
    ])
    expect(await dir.invite({ email: 'bo@x.com' })).toEqual({ id: 'auth0|2' })
    expect(sent).toEqual([['bo@x.com', 'https://t']])
    await dir.block('auth0|2')
    await dir.unblock('auth0|2')
    await dir.remove('auth0|2')
    s.done()
  })

  it('sets the roles: adds the missing ones and removes the others', async () => {
    const { s, dir } = make([
      {
        method: 'GET',
        path: '/api/v2/roles?per_page=100',
        response: [
          { id: 'rol_v', name: 'viewer' },
          { id: 'rol_a', name: 'admin' },
        ],
      },
      {
        method: 'GET',
        path: '/api/v2/users/auth0%7C1/roles',
        response: [{ id: 'rol_a', name: 'admin' }],
      },
      {
        method: 'DELETE',
        path: '/api/v2/users/auth0%7C1/roles',
        body: { roles: ['rol_a'] },
        status: 204,
      },
      {
        method: 'POST',
        path: '/api/v2/users/auth0%7C1/roles',
        body: { roles: ['rol_v'] },
        status: 204,
      },
    ])
    await dir.setIdpRoles('auth0|1', ['viewer'])
    s.done()
  })

  it('sets the roles in an organization', async () => {
    const { s, dir } = make([
      {
        method: 'GET',
        path: '/api/v2/roles?per_page=100',
        response: [{ id: 'rol_v', name: 'viewer' }],
      },
      { method: 'GET', path: '/api/v2/organizations/org_1/members/auth0%7C1/roles', response: [] },
      {
        method: 'POST',
        path: '/api/v2/organizations/org_1/members/auth0%7C1/roles',
        body: { roles: ['rol_v'] },
        status: 204,
      },
    ])
    await dir.setIdpRoles('auth0|1', ['viewer'], 'org_1')
    s.done()
  })

  it('refuses an unknown role name', async () => {
    const { dir } = make([{ method: 'GET', path: '/api/v2/roles?per_page=100', response: [] }])
    await expect(dir.setIdpRoles('auth0|1', ['nope'])).rejects.toThrow(/nope/)
  })
})
