import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { MemoryGrantStore } from '@benchdog-ts/authz'
import { adminApiContract, observeApiContract } from '@benchdog-ts/api-tests'
import { AUTHZ_ADMIN_POLICY } from '@benchdog-ts/authz-tests/admin'
import { contractOptions, observeContractOptions } from '@benchdog-ts/api-tests/fixture'
import { MemoryStore } from '@benchdog-ts/core'
import { describe, expect, it } from 'vitest'

import { DASHBOARD_PERMISSIONS, DASHBOARD_ROLES, createAdminApi } from '../src/index.js'
import type { Role } from '../src/index.js'
import { DASHBOARD_POLICY, authzAdmin } from '../src/authz.js'

// ADR 0105: with Authz, the admin API checks its own permissions with Authz. The roleFor shim
// keeps the hosts that give only roleFor, so the contract passes with no change.
const serve = async (handle: (request: Request) => Promise<Response>) => {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = chunks.length ? Buffer.concat(chunks) : undefined
    const response = await handle(
      new Request(`http://127.0.0.1${req.url}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        ...(body && req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}),
      }),
    )
    res.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body) for await (const c of response.body) res.write(c)
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>(done => {
        server.closeAllConnections()
        server.close(() => done())
      }),
  }
}

adminApiContract('createAdminApi with the Authz dogfood', () =>
  serve(
    createAdminApi({
      ...contractOptions(),
      authz: authzAdmin({ store: new MemoryGrantStore(), policy: AUTHZ_ADMIN_POLICY }),
    }),
  ),
)

// The Observe routes check observe.read, observe.write and observe.admin with Authz. The roleFor
// shim gives them to the same roles as before, so the Observe contract passes with no change.
observeApiContract('createAdminApi with the Authz dogfood', observe =>
  serve(
    createAdminApi({
      ...observeContractOptions(observe),
      authz: authzAdmin({ store: new MemoryGrantStore(), policy: AUTHZ_ADMIN_POLICY }),
    }),
  ),
)

describe('the dashboard permissions (ADR 0105)', () => {
  it('has the thirteen permissions, and the four built-in roles in rank order', () => {
    expect(DASHBOARD_PERMISSIONS).toHaveLength(13)
    expect(DASHBOARD_ROLES.viewer).toEqual(['flag.read', 'audit.read', 'observe.read'])
    expect(DASHBOARD_ROLES.editor).toContain('observe.write')
    expect(DASHBOARD_ROLES.approver).not.toContain('observe.admin')
    for (const [lower, higher] of [
      ['viewer', 'editor'],
      ['editor', 'approver'],
      ['approver', 'admin'],
    ] as const)
      for (const p of DASHBOARD_ROLES[lower]) expect(DASHBOARD_ROLES[higher]).toContain(p)
    expect(DASHBOARD_ROLES.admin).toEqual([...DASHBOARD_PERMISSIONS])
  })

  it('is the policy of the dogfood', () => {
    expect(DASHBOARD_POLICY.roles.editor).toEqual({ permissions: DASHBOARD_ROLES.editor })
  })
})

describe('the Authz dogfood', () => {
  const api = () => {
    const dashboardGrants = new MemoryGrantStore()
    const handle = createAdminApi({
      store: new MemoryStore(),
      environments: [{ name: 'development' }, { name: 'production' }],
      authenticate: request => {
        const id = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
        return id ? { id } : null
      },
      roleFor: user => (user.id === 'val' ? 'viewer' : user.id === 'alice' ? 'admin' : null),
      authz: authzAdmin({
        store: new MemoryGrantStore(),
        policy: AUTHZ_ADMIN_POLICY,
        dashboardGrants,
        listUsers: () => [{ id: 'val', name: 'Val' }, { id: 'alice' }],
      }),
    })
    const call = async (user: string, method: string, path: string, body?: unknown) => {
      const r = await handle(
        new Request(`http://x${path}`, {
          method,
          headers: {
            authorization: `Bearer ${user}`,
            ...(body ? { 'content-type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      )
      return {
        status: r.status,
        body: (r.status === 204 ? null : await r.json()) as Record<string, unknown>,
      }
    }
    return { call, dashboardGrants }
  }

  it('gives the permissions of the user in each environment (GET /authz/me)', async () => {
    const { call } = api()
    expect((await call('val', 'GET', '/authz/me')).body).toEqual({
      permissions: {
        development: ['audit.read', 'flag.read', 'observe.read'],
        production: ['audit.read', 'flag.read', 'observe.read'],
      },
    })
  })

  it('adds the dashboard grants to the roleFor shim', async () => {
    const { call, dashboardGrants } = api()
    const flag = { key: 'x', gates: { boolean: true } }
    expect(
      (await call('val', 'PUT', '/environments/development/flags/x', { flag, reason: 'r' })).status,
    ).toBe(403)
    await dashboardGrants.grant({ subject: 'val', role: 'editor', tenant: 'development' })
    expect(
      (await call('val', 'PUT', '/environments/development/flags/x', { flag, reason: 'r' })).status,
    ).toBe(200)
    expect(
      (await call('val', 'PUT', '/environments/production/flags/x', { flag, reason: 'r' })).status,
    ).toBe(403)
  })

  it('a dashboard deny grant takes a role of the shim away (ADR 0104)', async () => {
    const { call, dashboardGrants } = api()
    await dashboardGrants.grant({
      subject: 'val',
      role: 'viewer',
      tenant: 'production',
      effect: 'deny',
    })
    expect((await call('val', 'GET', '/environments/production/flags')).status).toBe(403)
    expect((await call('val', 'GET', '/environments/development/flags')).status).toBe(200)
  })

  it('gives a role of the dashboard policy its rights, and an unknown role none', async () => {
    const as = (role: string) => {
      const handle = createAdminApi({
        store: new MemoryStore(),
        environments: [{ name: 'production' }],
        authenticate: () => ({ id: 'olga' }),
        roleFor: () => role as Role,
        references: { root: '/srv/app', generatedAt: '2026-12-01T00:00:00.000Z', references: {} },
        authz: authzAdmin({
          store: new MemoryGrantStore(),
          policy: AUTHZ_ADMIN_POLICY,
          dashboardPolicy: { roles: { auditor: { permissions: ['flag.read'] } }, rules: [] },
        }),
      })
      return (path: string) => handle(new Request(`http://x${path}`))
    }
    const auditor = as('auditor')
    expect((await auditor('/environments/production/flags')).status).toBe(200)
    expect((await auditor('/environments/production/audit')).status).toBe(403)
    expect((await auditor('/references')).status).toBe(200)
    expect(await (await auditor('/me')).json()).toMatchObject({ roles: { production: 'auditor' } })
    for (const role of ['owner', 'constructor'])
      expect((await as(role)('/environments/production/flags')).status).toBe(403)
  })

  it('lists the users of the host hook (GET /authz/users)', async () => {
    const { call } = api()
    expect((await call('val', 'GET', '/authz/users')).body).toEqual({
      users: [{ id: 'val', name: 'Val' }, { id: 'alice' }],
    })
  })
})
