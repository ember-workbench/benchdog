import { scriptedFetch } from '@benchdog-ts/authz-tests'
import { describe, expect, it } from 'vitest'

import { supabaseDirectory } from '../src/index.js'

const user = {
  id: 'u1',
  email: 'ana@x.com',
  user_metadata: { name: 'Ana' },
  app_metadata: { roles: ['viewer'] },
  banned_until: null,
}

describe('supabaseDirectory (Supabase Auth admin API)', () => {
  it('lists (with a filter by email), gets, invites, bans, unbans, sets roles and removes', async () => {
    const s = scriptedFetch('Bearer srk', [
      {
        method: 'GET',
        path: '/auth/v1/admin/users?page=1&per_page=50',
        response: {
          users: [user, { id: 'u2', email: 'bo@x.com', banned_until: '2999-01-01T00:00:00Z' }],
        },
      },
      {
        method: 'GET',
        path: '/auth/v1/admin/users/u2',
        response: { id: 'u2', email: 'bo@x.com', banned_until: '2999-01-01T00:00:00Z' },
      },
      {
        method: 'POST',
        path: '/auth/v1/invite',
        body: { email: 'cy@x.com' },
        response: { id: 'u3' },
      },
      {
        method: 'PUT',
        path: '/auth/v1/admin/users/u3',
        body: { app_metadata: { tenant: 'acme', roles: ['viewer'] } },
        response: {},
      },
      {
        method: 'PUT',
        path: '/auth/v1/admin/users/u1',
        body: { ban_duration: '876000h' },
        response: {},
      },
      {
        method: 'PUT',
        path: '/auth/v1/admin/users/u1',
        body: { ban_duration: 'none' },
        response: {},
      },
      {
        method: 'PUT',
        path: '/auth/v1/admin/users/u1',
        body: { app_metadata: { roles: ['admin'] } },
        response: {},
      },
      { method: 'DELETE', path: '/auth/v1/admin/users/u1', response: {} },
    ])
    const dir = supabaseDirectory({
      url: 'https://abc.supabase.co',
      serviceRoleKey: 'srk',
      fetch: s.fetch,
    })
    expect(await dir.list({ query: 'ana' })).toEqual({
      users: [{ id: 'u1', email: 'ana@x.com', name: 'Ana', blocked: false, roles: ['viewer'] }],
    })
    expect(await dir.get('u2')).toMatchObject({ blocked: true })
    expect(await dir.invite({ email: 'cy@x.com', tenant: 'acme', roles: ['viewer'] })).toEqual({
      id: 'u3',
    })
    await dir.block('u1')
    await dir.unblock('u1')
    await dir.setIdpRoles('u1', ['admin'])
    await dir.remove('u1')
    s.done()
  })
})
