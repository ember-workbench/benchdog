import { UnsupportedPlanError } from '@benchdog-ts/authz'
import type { Principal } from '@benchdog-ts/authz'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({
  options: [] as unknown[],
  writeModel: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  check: vi.fn(),
}))

vi.mock('@openfga/sdk', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    OpenFgaClient: class {
      writeAuthorizationModel = sdk.writeModel
      read = sdk.read
      write = sdk.write
      check = sdk.check
      constructor(options: unknown) {
        sdk.options.push(options)
      }
    },
  }
})

const { openFgaEngine, syncOpenFga } = await import('../src/index.js')

beforeEach(() => {
  sdk.options.length = 0
  for (const fn of [sdk.writeModel, sdk.read, sdk.write, sdk.check]) fn.mockReset()
})

describe('syncOpenFga (client faked)', () => {
  const policy = { roles: { viewer: { permissions: ['a.read'] } }, rules: [] }

  it('reads each page, keeps the policy tuples, and writes and deletes the difference', async () => {
    sdk.writeModel.mockResolvedValue({ authorization_model_id: 'M1' })
    const old = (object: string, extra = {}) => ({
      key: { user: 'u', relation: 'granted', object, ...extra },
    })
    sdk.read
      .mockResolvedValueOnce({
        tuples: [
          old('permission:gone'),
          old('doc:1'),
          old('rule:9', { condition: { name: 'c', context: {} } }),
        ],
        continuation_token: 'next',
      })
      .mockResolvedValueOnce({
        tuples: [
          {
            key: { user: 'role:viewer#assignee', relation: 'granted', object: 'permission:a.read' },
          },
        ],
        continuation_token: '',
      })
    sdk.write.mockResolvedValue({})
    const result = await syncOpenFga(policy, { url: 'http://x', storeId: 'S', token: 'T' })
    expect(result).toEqual({ modelId: 'M1', written: 0, deleted: 2 })
    expect(sdk.read).toHaveBeenNthCalledWith(1, {}, { pageSize: 100 })
    expect(sdk.read).toHaveBeenNthCalledWith(2, {}, { pageSize: 100, continuationToken: 'next' })
    expect(sdk.write).toHaveBeenCalledTimes(1)
    expect(sdk.write).toHaveBeenCalledWith({
      deletes: [
        { user: 'u', relation: 'granted', object: 'permission:gone' },
        { user: 'u', relation: 'granted', object: 'rule:9' },
      ],
    })
    expect(sdk.options[0]).toMatchObject({
      apiUrl: 'http://x',
      storeId: 'S',
      credentials: { config: { token: 'T' } },
    })
    expect(sdk.options[1]).toMatchObject({ authorizationModelId: 'M1' })
  })

  it('writes in batches of 100', async () => {
    sdk.writeModel.mockResolvedValue({ authorization_model_id: 'M' })
    sdk.read.mockResolvedValue({ tuples: [], continuation_token: undefined })
    sdk.write.mockResolvedValue({})
    const permissions = Array.from({ length: 250 }, (_, i) => `p${i}`)
    const result = await syncOpenFga(
      { roles: { r: { permissions } }, rules: [] },
      { url: 'u', storeId: 's' },
    )
    expect(result).toEqual({ modelId: 'M', written: 250, deleted: 0 })
    expect(sdk.write.mock.calls.map(c => c[0].writes.length)).toEqual([100, 100, 50])
    expect(sdk.options[0]).not.toHaveProperty('credentials')
    expect(sdk.options[0]).not.toHaveProperty('authorizationModelId')
  })
})

describe('openFgaEngine (client faked)', () => {
  const p: Principal = {
    id: 'u:1',
    kind: 'user',
    roles: ['r 1'],
    permissions: ['x.y'],
    tenant: 't',
    attributes: { a: 1 },
  }
  const engine = () => openFgaEngine({ url: 'u', storeId: 's', modelId: 'm' })
  const answers = (map: Record<string, boolean>) =>
    sdk.check.mockImplementation(async (q: { relation: string }) => ({ allowed: map[q.relation] }))

  it('asks with contextual tuples and the facts', async () => {
    answers({ check_denied: false, check_granted: true })
    const d = await engine().check(
      p,
      'read',
      { kind: 'doc', id: 'd1', tenant: 't', attributes: { b: 2 } },
      { c: 3 },
    )
    expect(d).toEqual({ allow: true, reason: 'ALLOW' })
    expect(sdk.check).toHaveBeenCalledWith({
      user: 'user:u%3A1',
      relation: 'check_denied',
      object: 'permission:doc.read',
      contextualTuples: [
        { user: 'user:u%3A1', relation: 'assignee', object: 'role:r%201' },
        { user: 'user:u%3A1', relation: 'granted', object: 'permission:x.y' },
        { user: 'permission:doc.%2A', relation: 'parent', object: 'permission:doc.read' },
        { user: 'permission:%2A', relation: 'parent', object: 'permission:doc.%2A' },
      ],
      context: {
        principal: { id: 'u:1', tenant: 't', attributes: { a: 1 } },
        resource: { id: 'd1', tenant: 't', attributes: { b: 2 } },
        context: { c: 3 },
      },
    })
  })

  it('decides DENY, ALLOW and NO_MATCH, also for many checks', async () => {
    const q = { kind: 'doc', attributes: {} }
    answers({ check_denied: true, check_granted: true })
    expect(await engine().check(p, 'read', q)).toEqual({ allow: false, reason: 'DENY' })
    answers({ check_denied: false, check_granted: false })
    expect(await engine().check(p, 'read', q)).toEqual({ allow: false, reason: 'NO_MATCH' })
    // Each check has its own answer, so the order counts.
    sdk.check.mockImplementation(async (c: { relation: string; object: string }) => ({
      allowed:
        c.relation === 'check_granted'
          ? c.object !== 'permission:doc.list'
          : c.object === 'permission:doc.write',
    }))
    expect(
      await engine().checkMany(p, [
        { action: 'read', resource: q },
        { action: 'write', resource: q },
        { action: 'list', resource: q },
      ]),
    ).toEqual([
      { allow: true, reason: 'ALLOW' },
      { allow: false, reason: 'DENY' },
      { allow: false, reason: 'NO_MATCH' },
    ])
    const noTenant = { id: 'u', kind: 'user' as const, roles: [], attributes: {} }
    await engine().check(noTenant, 'read', q)
    expect(sdk.check.mock.lastCall?.[0].context.principal).toEqual({ id: 'u', attributes: {} })
    expect(sdk.check.mock.lastCall?.[0].context.resource).toEqual({ attributes: {} })
  })

  it('plans never, always, or throws', async () => {
    const plan = (map: Record<string, boolean>) => {
      answers(map)
      return engine().plan(p, 'read', 'doc')
    }
    expect(await plan({ denied: true, granted: true })).toBe('never')
    expect(await plan({ granted: false, granted_r_any: false })).toBe('never')
    expect(await plan({ granted: true, denied_r_any: false })).toBe('always')
    await expect(plan({ granted: true, denied_r_any: true })).rejects.toThrow(UnsupportedPlanError)
    await expect(plan({ granted: false, granted_r_any: true })).rejects.toThrow(
      'OpenFGA: the plan for doc.read depends on resource attributes.',
    )
  })
})
