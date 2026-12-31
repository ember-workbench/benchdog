import { MemoryStore, MemoryUsageStore } from '@benchdog-ts/core'
import { describe, expect, it } from 'vitest'

import { createAdminApi } from '../src/index.js'
import type { Role } from '../src/index.js'

const api = (basePath?: string) =>
  createAdminApi({
    store: new MemoryStore(),
    environments: [{ name: 'production' }],
    authenticate: () => ({ id: 'alice' }),
    roleFor: () => 'admin',
    ...(basePath ? { basePath } : {}),
  })

describe('createAdminApi', () => {
  it('serves below its base path', async () => {
    const handle = api('/benchdog/api')
    const ok = await handle(new Request('http://x/benchdog/api/environments'))
    expect(ok.status).toBe(200)
    const outside = await handle(new Request('http://x/environments'))
    expect(outside.status).toBe(404)
  })

  it('reads the references from an async function at request time', async () => {
    let calls = 0
    const handle = createAdminApi({
      store: new MemoryStore(),
      environments: [{ name: 'production' }],
      authenticate: () => ({ id: 'alice' }),
      roleFor: () => 'viewer',
      references: async () => {
        calls++
        return { root: '/srv/app', generatedAt: '2026-12-01T00:00:00.000Z', references: {} }
      },
    })
    const r = await handle(new Request('http://x/references'))
    expect(r.status).toBe(200)
    expect((await r.json()).root).toBe('/srv/app')
    await handle(new Request('http://x/references'))
    expect(calls).toBe(2)
  })

  it('gives 404 for the references when they are not configured', async () => {
    const r = await api()(new Request('http://x/references'))
    expect(r.status).toBe(404)
    expect(await r.json()).toMatchObject({ code: 'NOT_FOUND' })
  })

  it('refuses the references to a user with no role in any environment', async () => {
    const handle = createAdminApi({
      store: new MemoryStore(),
      environments: [{ name: 'production' }],
      authenticate: () => ({ id: 'mallory' }),
      roleFor: () => null,
      references: { root: '/srv/app', generatedAt: '2026-12-01T00:00:00.000Z', references: {} },
    })
    expect((await handle(new Request('http://x/references'))).status).toBe(403)
  })

  it('gives a problem for an unknown route', async () => {
    const r = await api()(new Request('http://x/nope'))
    expect(r.status).toBe(404)
    expect(await r.json()).toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })

  it('refuses a body that is not JSON', async () => {
    const r = await api()(
      new Request('http://x/environments/production/flags/a', { method: 'PUT', body: '{nope' }),
    )
    expect(r.status).toBe(422)
  })

  it('records the dashboard as the source when the header says so', async () => {
    const store = new MemoryStore()
    const handle = createAdminApi({
      store,
      environments: [{ name: 'production' }],
      authenticate: () => ({ id: 'alice', name: 'Alice' }),
      roleFor: () => 'admin',
    })
    await handle(
      new Request('http://x/environments/production/flags/a', {
        method: 'PUT',
        headers: { 'x-benchdog-source': 'dashboard' },
        body: JSON.stringify({ flag: { key: 'a' }, reason: 'r' }),
      }),
    )
    const [entry] = await store.auditLog('production')
    expect(entry!.source).toBe('dashboard')
    expect(entry!.actor).toEqual({ id: 'alice', name: 'Alice' })
  })

  it('does not trust an unknown source header', async () => {
    const store = new MemoryStore()
    const handle = createAdminApi({
      store,
      environments: [{ name: 'production' }],
      authenticate: () => ({ id: 'alice' }),
      roleFor: () => 'admin',
    })
    await handle(
      new Request('http://x/environments/production/flags/a', {
        method: 'PUT',
        headers: { 'x-benchdog-source': 'worker' },
        body: JSON.stringify({ flag: { key: 'a' }, reason: 'r' }),
      }),
    )
    expect((await store.auditLog('production'))[0]!.source).toBe('api')
  })
})

describe('GET /environments/:env/audit/verify', () => {
  it('finds an entry that changed after the write', async () => {
    const store = new MemoryStore()
    const handle = createAdminApi({
      store,
      environments: [{ name: 'production' }],
      authenticate: () => ({ id: 'val' }),
      roleFor: () => 'viewer',
    })
    const verify = async () =>
      (await handle(new Request('http://x/environments/production/audit/verify'))).json()
    const who = { actor: { id: 'alice' }, source: 'api' as const, reason: 'r' }
    for (const key of ['a', 'b'])
      await store.write('production', { kind: 'putFlag', flag: { key } }, who)
    expect(await verify()).toEqual({ valid: true })

    const [first, second] = await store.auditLog('production')
    store.auditLog = async () => [first!, { ...second!, actor: { id: 'mallory' } }]
    expect(await verify()).toEqual({ valid: false, seq: 2, error: 'HASH_MISMATCH' })
  })
})

describe('GET /environments/:env/usage', () => {
  it('gives the recorded usage of each flag, and says which flag is stale', async () => {
    const DAY = 86_400_000
    const now = Date.now()
    // Each flag had its last change 45 days ago.
    const store = new MemoryStore({ clock: () => now - 45 * DAY })
    const usage = new MemoryUsageStore()
    const lastEvaluatedAt = new Date(now - DAY).toISOString()
    const gates = { ramp: { percentageOfActors: 50 }, done: { boolean: true } }
    for (const [key, gate] of Object.entries(gates))
      await store.write(
        'production',
        { kind: 'putFlag', flag: { key, gates: gate } },
        { actor: { id: 'alice' }, source: 'api' },
      )
    await usage.record('production', [
      { flag: 'ramp', lastEvaluatedAt, lastVariation: 'off', count: 7 },
      { flag: 'done', lastEvaluatedAt, lastVariation: 'on', count: 3 },
    ])
    const handle = createAdminApi({
      store,
      usage,
      environments: [{ name: 'production' }],
      authenticate: () => ({ id: 'val' }),
      roleFor: () => 'viewer',
    })
    const r = await handle(new Request('http://x/environments/production/usage'))
    expect(await r.json()).toEqual({
      flags: {
        ramp: { lastEvaluatedAt, lastVariation: 'off', count: 7, stale: false },
        done: {
          lastEvaluatedAt,
          lastVariation: 'on',
          count: 3,
          stale: true,
          staleReason: 'The same for everyone for 30 days',
        },
      },
    })
  })
})

describe('a value of roleFor that is not a role of the API', () => {
  /** An API whose user has `role`, as a host with no type check can give it. */
  const setup = (role: unknown) => {
    const store = new MemoryStore()
    const handle = createAdminApi({
      store,
      environments: [{ name: 'production' }],
      authenticate: () => ({ id: 'mallory' }),
      roleFor: () => role as Role,
      references: { root: '/srv/app', generatedAt: '2026-12-01T00:00:00.000Z', references: {} },
      audience: { lookupActors: () => [{ type: 'user', id: 'u1' }] },
    })
    const call = async (path: string, init?: RequestInit) => {
      const response = await handle(new Request(`http://x${path}`, init))
      return { status: response.status, body: await response.json() }
    }
    const putFlag = () =>
      call('/environments/production/flags/a', {
        method: 'PUT',
        body: JSON.stringify({ flag: { key: 'a' }, reason: 'r' }),
      })
    return { store, call, putFlag }
  }

  const VALUES: [unknown][] = [
    ['owner'],
    ['constructor'],
    ['__proto__'],
    [['admin']],
    [''],
    [undefined],
    [null],
  ]

  it.each(VALUES)('refuses a write for %j, as for a role that is too low', async role => {
    const { store, putFlag } = setup(role)
    const refused = await putFlag()
    expect(refused).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } })
    expect(refused).toEqual(await setup('viewer').putFlag())
    expect(await store.auditLog('production')).toEqual([])
  })

  it.each(VALUES)('refuses each read for %j', async role => {
    const { call } = setup(role)
    for (const path of [
      '/environments/production/flags',
      '/environments/production/audit',
      '/references',
      '/actors?q=u',
    ])
      expect(await call(path), path).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } })
  })

  it.each(VALUES)('gives the dashboard no role for %j', async role => {
    expect((await setup(role).call('/me')).body).toEqual({ user: { id: 'mallory' }, roles: {} })
  })

  it('gives a role of the API its rights', async () => {
    const { call, putFlag } = setup('editor')
    expect((await call('/me')).body.roles).toEqual({ production: 'editor' })
    expect((await call('/references')).status).toBe(200)
    expect((await call('/actors?q=u')).status).toBe(200)
    expect((await putFlag()).status).toBe(200)
  })
})
