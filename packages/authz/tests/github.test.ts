import { describe, expect, it } from 'vitest'

import { GitHubOrgError, githubOrgRoles } from '../src/index.js'
import type { GitHubOrgRolesOptions } from '../src/index.js'

type State = 'active' | 'pending'

/** A fake GitHub API for one org. It records each call and the token that the call used. */
function fakeGitHub() {
  const org = {
    /** login (lower case) → org membership. */
    members: new Map<string, { state: State; role: 'admin' | 'member' }>(),
    /** team slug → login (lower case) → state. */
    teams: new Map<string, Map<string, State>>(),
  }
  const calls: { path: string; token: string | null }[] = []
  let fail: { status: number; headers?: Record<string, string> } | 'network' | null = null

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    })

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const path = url.pathname
    const auth = new Headers(init?.headers).get('authorization')
    calls.push({ path, token: auth })
    if (fail === 'network') throw new TypeError('fetch failed')
    if (fail) return json(fail.status, { message: 'Server Error' }, fail.headers)
    let m = /^\/orgs\/ember-workbench\/memberships\/([^/]+)$/i.exec(path)
    if (m) {
      const got = org.members.get(decodeURIComponent(m[1]!).toLowerCase())
      return got ? json(200, got) : json(404, { message: 'Not Found' })
    }
    m = /^\/orgs\/ember-workbench\/teams\/([^/]+)\/memberships\/([^/]+)$/i.exec(path)
    if (m) {
      const state = org.teams.get(m[1]!)?.get(decodeURIComponent(m[2]!).toLowerCase())
      return state ? json(200, { state, role: 'member' }) : json(404, { message: 'Not Found' })
    }
    return json(404, { message: 'Not Found' })
  }

  const member = (login: string, role: 'admin' | 'member' = 'member', state: State = 'active') =>
    org.members.set(login.toLowerCase(), { state, role })
  const join = (team: string, login: string, state: State = 'active') => {
    if (!org.teams.has(team)) org.teams.set(team, new Map())
    org.teams.get(team)!.set(login.toLowerCase(), state)
  }
  const leave = (team: string, login: string) => org.teams.get(team)?.delete(login.toLowerCase())
  const setFail = (f: typeof fail) => {
    fail = f
  }
  return { fetch, calls, member, join, leave, setFail }
}

const ROLES = ['viewer', 'editor', 'approver', 'admin'] as const

function setup(options: Partial<GitHubOrgRolesOptions<(typeof ROLES)[number]>> = {}) {
  const gh = fakeGitHub()
  let time = 1_000_000
  let tokens = 0
  const roles = githubOrgRoles({
    org: 'Ember-Workbench',
    teamPrefix: 'benchdog-',
    roles: ROLES,
    token: async () => `t${++tokens}`,
    fetch: gh.fetch,
    now: () => time,
    ...options,
  })
  return {
    gh,
    roles,
    advance: (ms: number) => {
      time += ms
    },
    tokens: () => tokens,
  }
}

const MIN = 60_000

describe('githubOrgRoles', () => {
  it('gives the owner role to an org owner', async () => {
    const { gh, roles } = setup({ ownerRole: 'admin' })
    gh.member('octo', 'admin')
    expect(await roles.roleFor('octo')).toBe('admin')
    expect(gh.calls.map(c => c.path)).toEqual(['/orgs/Ember-Workbench/memberships/octo'])
  })

  it('gives no role to an org owner with no team when ownerRole is not set', async () => {
    const { gh, roles } = setup()
    gh.member('octo', 'admin')
    expect(await roles.roleFor('octo')).toBeUndefined()
  })

  it('gives an org owner the role of a team when ownerRole is not set', async () => {
    const { gh, roles } = setup()
    gh.member('octo', 'admin')
    gh.join('benchdog-editors', 'octo')
    expect(await roles.roleFor('octo')).toBe('editor')
  })

  it.each([
    ['benchdog-viewers', 'viewer'],
    ['benchdog-editors', 'editor'],
    ['benchdog-approvers', 'approver'],
    ['benchdog-admins', 'admin'],
  ])('gives the role of the team %s', async (team, role) => {
    const { gh, roles } = setup()
    gh.member('val')
    gh.join(team, 'val')
    expect(await roles.roleFor('val')).toBe(role)
  })

  it('gives the higher role for two teams', async () => {
    const { gh, roles } = setup()
    gh.member('val')
    gh.join('benchdog-viewers', 'val')
    gh.join('benchdog-approvers', 'val')
    expect(await roles.roleFor('val')).toBe('approver')
  })

  it('checks the teams from the highest role down, and stops at the first active one', async () => {
    const { gh, roles } = setup()
    gh.member('val')
    gh.join('benchdog-approvers', 'val')
    await roles.roleFor('val')
    expect(gh.calls.map(c => c.path)).toEqual([
      '/orgs/Ember-Workbench/memberships/val',
      '/orgs/Ember-Workbench/teams/benchdog-admins/memberships/val',
      '/orgs/Ember-Workbench/teams/benchdog-approvers/memberships/val',
    ])
  })

  it('ignores a pending team membership', async () => {
    const { gh, roles } = setup()
    gh.member('val')
    gh.join('benchdog-admins', 'val', 'pending')
    gh.join('benchdog-viewers', 'val')
    expect(await roles.roleFor('val')).toBe('viewer')
  })

  it('ignores a pending org membership, also for an owner', async () => {
    const { gh, roles } = setup({ ownerRole: 'admin' })
    gh.member('val', 'admin', 'pending')
    gh.join('benchdog-admins', 'val', 'pending')
    expect(await roles.roleFor('val')).toBeUndefined()
    expect(gh.calls).toHaveLength(1)
  })

  it('gives no role to a login that is not in the org (404), with one call', async () => {
    const { gh, roles } = setup({ ownerRole: 'admin' })
    expect(await roles.roleFor('stranger')).toBeUndefined()
    expect(gh.calls).toHaveLength(1)
  })

  it('gives no role to an org member with no team', async () => {
    const { gh, roles } = setup()
    gh.member('val')
    gh.join('kiln-admins', 'val')
    expect(await roles.roleFor('val')).toBeUndefined()
    expect(gh.calls).toHaveLength(5)
  })

  it('throws on a 500, and does not cache the error', async () => {
    const { gh, roles } = setup()
    gh.member('val')
    gh.join('benchdog-editors', 'val')
    gh.setFail({ status: 500 })
    await expect(roles.roleFor('val')).rejects.toThrow(GitHubOrgError)
    await expect(roles.roleFor('val')).rejects.toThrow(/500/)
    gh.setFail(null)
    expect(await roles.roleFor('val')).toBe('editor')
  })

  it('throws on a network error, with the cause', async () => {
    const { gh, roles } = setup()
    gh.setFail('network')
    const error = await roles.roleFor('val').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(GitHubOrgError)
    expect((error as Error).message).toMatch(/fetch failed/)
    expect((error as Error).cause).toBeInstanceOf(TypeError)
  })

  it('puts the rate limit headers in the error text', async () => {
    const { gh, roles } = setup()
    gh.setFail({
      status: 403,
      headers: {
        'x-ratelimit-limit': '5000',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': '1765560000',
      },
    })
    const error = (await roles.roleFor('val').catch((e: unknown) => e)) as GitHubOrgError
    expect(error.status).toBe(403)
    expect(error.message).toContain('403')
    expect(error.message).toContain('0 of 5000 remaining')
    expect(error.message).toContain(new Date(1765560000 * 1000).toISOString())
  })

  it('puts retry-after in the error text', async () => {
    const { gh, roles } = setup()
    gh.setFail({ status: 429, headers: { 'retry-after': '60' } })
    await expect(roles.roleFor('val')).rejects.toThrow(/retry after 60 s/)
  })

  it('throws on a 500 after a cached role expired, and does not give the old role', async () => {
    const { gh, roles, advance } = setup()
    gh.member('val')
    gh.join('benchdog-admins', 'val')
    expect(await roles.roleFor('val')).toBe('admin')
    advance(5 * MIN)
    gh.setFail({ status: 502 })
    await expect(roles.roleFor('val')).rejects.toThrow(GitHubOrgError)
  })

  it('makes no call for a cache hit within cacheMs', async () => {
    const { gh, roles, advance } = setup()
    gh.member('val')
    gh.join('benchdog-editors', 'val')
    expect(await roles.roleFor('val')).toBe('editor')
    const n = gh.calls.length
    advance(5 * MIN - 1)
    expect(await roles.roleFor('val')).toBe('editor')
    expect(gh.calls).toHaveLength(n)
  })

  it('caches no role too', async () => {
    const { gh, roles } = setup()
    expect(await roles.roleFor('stranger')).toBeUndefined()
    expect(await roles.roleFor('stranger')).toBeUndefined()
    expect(gh.calls).toHaveLength(1)
  })

  it('calls GitHub again after cacheMs', async () => {
    const { gh, roles, advance } = setup({ cacheMs: MIN })
    gh.member('val')
    gh.join('benchdog-editors', 'val')
    await roles.roleFor('val')
    const n = gh.calls.length
    advance(MIN)
    await roles.roleFor('val')
    expect(gh.calls.length).toBe(2 * n)
  })

  it('ends the role after the cache period when the person leaves the team', async () => {
    const { gh, roles, advance } = setup()
    gh.member('val')
    gh.join('benchdog-admins', 'val')
    expect(await roles.roleFor('val')).toBe('admin')
    gh.leave('benchdog-admins', 'val')
    advance(MIN)
    expect(await roles.roleFor('val')).toBe('admin')
    advance(4 * MIN)
    expect(await roles.roleFor('val')).toBeUndefined()
  })

  it('invalidate(login) removes one login from the cache', async () => {
    const { gh, roles } = setup()
    gh.member('val')
    gh.member('kim')
    gh.join('benchdog-admins', 'val')
    gh.join('benchdog-admins', 'kim')
    await roles.roleFor('val')
    await roles.roleFor('kim')
    gh.leave('benchdog-admins', 'val')
    gh.leave('benchdog-admins', 'kim')
    roles.invalidate('VAL')
    expect(await roles.roleFor('val')).toBeUndefined()
    expect(await roles.roleFor('kim')).toBe('admin')
  })

  it('invalidate() clears the cache', async () => {
    const { gh, roles } = setup()
    gh.member('val')
    gh.join('benchdog-admins', 'val')
    await roles.roleFor('val')
    gh.leave('benchdog-admins', 'val')
    roles.invalidate()
    expect(await roles.roleFor('val')).toBeUndefined()
  })

  it('does not cache a lookup that was running when invalidate came', async () => {
    const { gh, roles } = setup()
    gh.member('val')
    gh.join('benchdog-admins', 'val')
    const running = roles.roleFor('val')
    roles.invalidate('val')
    expect(await running).toBe('admin')
    gh.leave('benchdog-admins', 'val')
    expect(await roles.roleFor('val')).toBeUndefined()
  })

  it('compares logins with no case', async () => {
    const { gh, roles } = setup()
    gh.member('Octo-Cat')
    gh.join('benchdog-editors', 'octo-cat')
    expect(await roles.roleFor('OCTO-cat')).toBe('editor')
    const n = gh.calls.length
    expect(await roles.roleFor('octo-CAT')).toBe('editor')
    expect(gh.calls).toHaveLength(n)
  })

  it('uses a custom team map', async () => {
    const gh = fakeGitHub()
    const roles = githubOrgRoles({
      org: 'Ember-Workbench',
      teamPrefix: 'kiln-',
      roles: ['member', 'admin'],
      teams: { admins: 'admin', members: 'member', 'on-call': 'admin' },
      token: async () => 't',
      fetch: gh.fetch,
    })
    gh.member('val')
    gh.member('kim')
    gh.join('kiln-on-call', 'val')
    gh.join('kiln-members', 'kim')
    expect(await roles.roleFor('val')).toBe('admin')
    expect(await roles.roleFor('kim')).toBe('member')
  })

  it('makes the default team map from the plural of each role', async () => {
    const gh = fakeGitHub()
    const roles = githubOrgRoles({
      org: 'Ember-Workbench',
      teamPrefix: 'x-',
      roles: ['member', 'boss', 'deputy'],
      token: async () => 't',
      fetch: gh.fetch,
    })
    gh.member('val')
    gh.join('x-bosses', 'val')
    gh.member('kim')
    gh.join('x-deputies', 'kim')
    gh.member('lee')
    gh.join('x-members', 'lee')
    expect(await roles.roleFor('val')).toBe('boss')
    expect(await roles.roleFor('kim')).toBe('deputy')
    expect(await roles.roleFor('lee')).toBe('member')
  })

  it('calls the token function once for each batch of calls, and sends that token', async () => {
    const { gh, roles, advance, tokens } = setup()
    gh.member('val')
    gh.join('benchdog-viewers', 'val')
    await roles.roleFor('val')
    expect(tokens()).toBe(1)
    expect(new Set(gh.calls.map(c => c.token))).toEqual(new Set(['Bearer t1']))
    await roles.roleFor('val')
    expect(tokens()).toBe(1)
    advance(5 * MIN)
    gh.calls.length = 0
    await roles.roleFor('val')
    expect(tokens()).toBe(2)
    expect(new Set(gh.calls.map(c => c.token))).toEqual(new Set(['Bearer t2']))
  })

  it('throws a clear error when the token function fails', async () => {
    const { roles } = setup({
      token: () => Promise.reject(new Error('no installation')),
    })
    await expect(roles.roleFor('val')).rejects.toThrow(/token.*no installation/)
  })

  it('shares one lookup between calls at the same time', async () => {
    const { gh, roles } = setup()
    gh.member('val')
    gh.join('benchdog-admins', 'val')
    const got = await Promise.all([roles.roleFor('val'), roles.roleFor('VAL')])
    expect(got).toEqual(['admin', 'admin'])
    expect(gh.calls).toHaveLength(2)
  })

  it('uses apiUrl, and gives no role to a login that is not valid, with no call', async () => {
    const gh = fakeGitHub()
    const seen: string[] = []
    const roles = githubOrgRoles({
      org: 'Ember-Workbench',
      teamPrefix: 'benchdog-',
      roles: ROLES,
      token: async () => 't',
      apiUrl: 'https://github.example.com/api/v3/',
      fetch: (input, init) => {
        seen.push(String(input))
        return gh.fetch(String(input).replace('/api/v3', ''), init)
      },
    })
    expect(await roles.roleFor('../admin')).toBeUndefined()
    expect(await roles.roleFor('')).toBeUndefined()
    expect(seen).toEqual([])
    await roles.roleFor('val')
    expect(seen).toEqual(['https://github.example.com/api/v3/orgs/Ember-Workbench/memberships/val'])
  })

  it('refuses bad options', () => {
    const base = {
      org: 'Ember-Workbench',
      teamPrefix: 'benchdog-',
      roles: ROLES,
      token: async () => 't',
    }
    expect(() => githubOrgRoles({ ...base, cacheMs: 5 * MIN + 1 })).toThrow(/cacheMs/)
    expect(() => githubOrgRoles({ ...base, cacheMs: -1 })).toThrow(/cacheMs/)
    expect(() => githubOrgRoles({ ...base, roles: [] })).toThrow(/roles/)
    expect(() =>
      githubOrgRoles({ ...base, teams: { admins: 'owner' as (typeof ROLES)[number] } }),
    ).toThrow(/owner/)
    expect(() => githubOrgRoles({ ...base, ownerRole: 'root' as (typeof ROLES)[number] })).toThrow(
      /root/,
    )
  })
})
