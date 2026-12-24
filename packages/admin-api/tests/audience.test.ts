import { MemoryStore } from '@benchdog-ts/core'
import type { Flag } from '@benchdog-ts/core'
import { describe, expect, it } from 'vitest'

import { createAdminApi } from '../src/index.js'
import type { ActorQuery, AdminApiOptions, User } from '../src/index.js'

const PEOPLE = [
  { id: 'user:1', name: 'Ada' },
  { id: 'user:2', name: 'Bo' },
  { id: 'org:1', name: 'Acme' },
]

const setup = async (extra: Partial<AdminApiOptions> = {}, flags: Flag[] = []) => {
  const store = new MemoryStore()
  for (const flag of flags) {
    await store.write(
      'production',
      { kind: 'putFlag', flag },
      { actor: { id: 't' }, source: 'code', reason: 'r' },
    )
  }
  const handle = createAdminApi({
    store,
    environments: [{ name: 'production' }, { name: 'staging' }],
    authenticate: () => ({ id: 'alice' }),
    roleFor: () => 'viewer',
    ...extra,
  })
  return async (path: string) => {
    const r = await handle(new Request(`http://x${path}`))
    return { status: r.status, json: await r.json() }
  }
}

describe('GET /audience', () => {
  it('gives the union of the groups, in key order, with the flags that use each', async () => {
    const get = await setup(
      {
        groups: { staff: () => true, admins: () => false },
        audience: {
          groups: [
            { key: 'staff', description: 'The employees' },
            { key: 'trial', description: 'Accounts in a trial' },
          ],
        },
      },
      [
        { key: 'b', gates: { groups: ['staff', 'old-name'] } },
        { key: 'a', gates: { groups: ['staff'] } },
        { key: 'c', gates: { boolean: true } },
      ],
    )
    const r = await get('/audience?environment=production')
    expect(r.status).toBe(200)
    expect(r.json.groups).toEqual([
      { key: 'admins', registered: true, flags: [] },
      // A name that only a flag uses is not registered, but it shows.
      { key: 'old-name', registered: false, flags: ['b'] },
      { key: 'staff', description: 'The employees', registered: true, flags: ['a', 'b'] },
      { key: 'trial', description: 'Accounts in a trial', registered: false, flags: [] },
    ])
  })

  it('reads the flags of the environment in the query only', async () => {
    const get = await setup({}, [{ key: 'a', gates: { groups: ['staff'] } }])
    expect((await get('/audience?environment=staging')).json.groups).toEqual([])
  })

  it('gives the actor types, and says if a lookup exists', async () => {
    const get = await setup({
      audience: {
        actorTypes: [{ type: 'user', label: 'A person' }, { type: 'org' }],
        lookupActors: () => [],
      },
    })
    const r = await get('/audience?environment=production')
    expect(r.json.actorTypes).toEqual([
      { type: 'user', label: 'A person', lookup: true },
      { type: 'org', lookup: true },
    ])
    expect(r.json.actorLookup).toBe(true)
  })

  it('works with no audience option', async () => {
    const r = await (await setup())('/audience?environment=production')
    expect(r.status).toBe(200)
    expect(r.json).toEqual({ groups: [], actorTypes: [], actorLookup: false })
  })

  it('says that there is no lookup when there is no lookup function', async () => {
    const get = await setup({ audience: { actorTypes: [{ type: 'user' }] } })
    const r = await get('/audience?environment=production')
    expect(r.json.actorTypes).toEqual([{ type: 'user', lookup: false }])
    expect(r.json.actorLookup).toBe(false)
  })

  it('needs a signed-in user with a role in a known environment', async () => {
    const path = '/audience?environment=production'
    expect((await (await setup({ authenticate: () => null }))(path)).status).toBe(401)
    expect((await (await setup({ roleFor: () => null }))(path)).status).toBe(403)
    expect((await (await setup())('/audience?environment=qa')).status).toBe(404)
    expect((await (await setup())('/audience')).status).toBe(422)
  })

  it('shows in the capabilities', async () => {
    expect((await (await setup())('/capabilities')).json.audience).toBe(true)
  })
})

describe('GET /actors', () => {
  const lookup = () => {
    const calls: [ActorQuery, User][] = []
    const lookupActors = (query: ActorQuery, user: User) => {
      calls.push([query, user])
      return query.ids
        ? PEOPLE.filter(p => query.ids!.includes(p.id))
        : PEOPLE.filter(p => p.name.toLowerCase().includes(query.q!.toLowerCase()))
    }
    return { calls, options: { audience: { lookupActors } } }
  }

  it('finds actors by text, with the type and the default limit', async () => {
    const { calls, options } = lookup()
    const r = await (await setup(options))('/actors?q=a&type=user')
    expect(r.status).toBe(200)
    expect(r.json).toEqual({
      actors: [
        { id: 'user:1', name: 'Ada' },
        { id: 'org:1', name: 'Acme' },
      ],
    })
    expect(calls).toEqual([[{ q: 'a', type: 'user', limit: 10 }, { id: 'alice' }]])
  })

  it('finds actors by exact ids', async () => {
    const { calls, options } = lookup()
    const r = await (await setup(options))('/actors?ids=user:2,org:1,,')
    expect(r.json.actors.map((a: { id: string }) => a.id)).toEqual(['user:2', 'org:1'])
    expect(calls[0]![0]).toEqual({ ids: ['user:2', 'org:1'], limit: 2 })
  })

  it('clamps the limit to 1 through 50, and cuts the result to it', async () => {
    const { calls, options } = lookup()
    const get = await setup(options)
    expect((await get('/actors?q=&limit=999')).json.actors).toHaveLength(3)
    expect((await get('/actors?q=&limit=0')).json.actors).toHaveLength(1)
    expect((await get('/actors?q=&limit=-3')).json.actors).toHaveLength(1)
    expect((await get('/actors?q=&limit=nope')).json.actors).toHaveLength(3)
    expect((await get('/actors?q=&limit=2')).json.actors).toHaveLength(2)
    expect(calls.map(([query]) => query.limit)).toEqual([50, 1, 1, 10, 2])
  })

  it('gives an empty list with no lookup function', async () => {
    expect(await (await setup())('/actors?q=a')).toEqual({ status: 200, json: { actors: [] } })
  })

  it('refuses a request with no q and no ids', async () => {
    const r = await (await setup(lookup().options))('/actors?type=user')
    expect(r.status).toBe(422)
    expect(r.json.code).toBe('INVALID')
  })

  it('needs a signed-in user with a role', async () => {
    const { calls, options } = lookup()
    const noUser = await setup({ ...options, authenticate: () => null })
    expect((await noUser('/actors?q=a')).status).toBe(401)
    const noRole = await setup({ ...options, roleFor: () => null })
    expect((await noRole('/actors?q=a')).status).toBe(403)
    expect(calls).toEqual([])
  })
})

describe('GET /flags/:key/check', () => {
  const flags: Flag[] = [
    { key: 'search', gates: { actors: ['user:1'], groups: ['staff'] } },
    { key: 'off', enabled: false, gates: { boolean: true } },
  ]
  const options = { groups: { staff: (actor: { id: string }) => actor.id === 'user:7' } }

  it('says why the flag is on or off for an actor', async () => {
    const get = await setup(options, flags)
    const check = async (key: string, actor: string) =>
      (await get(`/flags/${key}/check?environment=production&actor=${actor}`)).json
    expect(await check('search', 'user:1')).toEqual({
      enabled: true,
      reason: 'The actor is in the actor list',
    })
    expect(await check('search', 'user:7')).toEqual({
      enabled: true,
      reason: 'The actor is in the group "staff"',
    })
    expect(await check('search', 'user:9')).toEqual({ enabled: false, reason: 'No gate matches' })
    expect(await check('off', 'user:1')).toEqual({ enabled: false, reason: 'The flag is off' })
  })

  it('names the rule that matches', async () => {
    const ruled: Flag = {
      key: 'ruled',
      rules: [
        {
          id: 'fives',
          expression: { Equal: [{ Property: ['flipper_id'] }, 'user:5'] },
          serve: { variation: 'on' },
        },
      ],
    }
    const get = await setup(options, [ruled])
    const check = async (actor: string) =>
      (await get(`/flags/ruled/check?environment=production&actor=${actor}`)).json
    expect(await check('user:5')).toEqual({ enabled: true, reason: 'The rule "fives" matches' })
    expect(await check('user:6')).toEqual({ enabled: false, reason: 'No gate matches' })
  })

  it('refuses bad input', async () => {
    const get = await setup(options, flags)
    expect((await get('/flags/search/check?environment=production')).status).toBe(422)
    expect((await get('/flags/nope/check?environment=production&actor=user:1')).status).toBe(404)
    expect((await get('/flags/search/check?environment=qa&actor=user:1')).status).toBe(404)
  })

  it('needs a signed-in user with a role in the environment', async () => {
    const path = '/flags/search/check?environment=production&actor=user:1'
    expect((await (await setup({ authenticate: () => null }, flags))(path)).status).toBe(401)
    expect((await (await setup({ roleFor: () => null }, flags))(path)).status).toBe(403)
  })
})
