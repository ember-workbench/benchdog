import { storeContract } from '@benchdog-ts/store-tests'
import { describe, expect, it } from 'vitest'

import { PrismaStore } from '../src/index.js'
import type { BenchdogPrismaClient, BenchdogPrismaModels } from '../src/index.js'

/** A client in memory. It runs the store without a Prisma engine. */
function memoryClient(): BenchdogPrismaClient {
  const flags = new Map<string, { environment: string; key: string; data: string }>()
  const segments = new Map<string, { environment: string; name: string; data: string }>()
  const audit: {
    environment: string
    seq: number
    hash: string
    at: Date
    flag: string | null
    data: string
  }[] = []
  const models: BenchdogPrismaModels = {
    benchdogFlag: {
      findMany: async ({ where }) =>
        [...flags.values()].filter(r => r.environment === where.environment),
      upsert: async ({ where, create, update }) => {
        const id = JSON.stringify(where.environment_key)
        flags.set(id, flags.has(id) ? { ...flags.get(id)!, ...update } : create)
      },
      delete: async ({ where }) => {
        flags.delete(JSON.stringify(where.environment_key))
      },
    },
    benchdogSegment: {
      findMany: async ({ where }) =>
        [...segments.values()].filter(r => r.environment === where.environment),
      upsert: async ({ where, create, update }) => {
        const id = JSON.stringify(where.environment_name)
        segments.set(id, segments.has(id) ? { ...segments.get(id)!, ...update } : create)
      },
      delete: async ({ where }) => {
        segments.delete(JSON.stringify(where.environment_name))
      },
    },
    benchdogAuditEntry: {
      findFirst: async ({ where }) =>
        audit.filter(r => r.environment === where.environment).at(-1) ?? null,
      findMany: async ({ where }) => audit.filter(r => r.environment === where.environment),
      create: async ({ data }) => {
        if (audit.some(r => r.environment === data.environment && r.seq === data.seq)) {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })
        }
        audit.push(data)
      },
    },
  }
  return {
    ...models,
    $transaction: fn => fn(models),
  }
}

storeContract('PrismaStore (memory)', () => new PrismaStore(memoryClient()))

describe('PrismaStore (memory): writes', () => {
  const who = { actor: { id: 'u' }, source: 'api' as const, reason: 'r' }

  it('writes the segment changes and the audit row columns', async () => {
    const prisma = memoryClient()
    const store = new PrismaStore(prisma)
    const expression = { op: 'in' as const, attribute: 'plan', values: ['pro'] }
    await store.write('e', { kind: 'putSegment', name: 's', expression }, who)
    expect((await store.load('e')).segments).toEqual({ s: expression })
    const row = await prisma.benchdogAuditEntry.findFirst({
      where: { environment: 'e' },
      orderBy: { seq: 'desc' },
    })
    expect(row).toMatchObject({ environment: 'e', seq: 1, flag: null })
    expect(row?.at).toBeInstanceOf(Date)
    await store.write('e', { kind: 'deleteSegment', name: 's' }, who)
    expect((await store.load('e')).segments).toEqual({})
  })

  it('tries again after a conflict and stops at the limit', async () => {
    const prisma = memoryClient()
    let failures = 2
    const store = new PrismaStore(
      {
        ...prisma,
        $transaction: fn => {
          if (failures-- > 0)
            return Promise.reject(Object.assign(new Error('x'), { code: 'P2002' }))
          return prisma.$transaction(fn)
        },
      },
      { maxRetries: 2 },
    )
    await store.write('e', { kind: 'putFlag', flag: { key: 'a' } }, who)
    failures = 3
    await expect(store.write('e', { kind: 'putFlag', flag: { key: 'b' } }, who)).rejects.toThrow(
      'x',
    )
    failures = 0
    const other = new PrismaStore({
      ...prisma,
      $transaction: () => Promise.reject(new Error('other')),
    })
    await expect(other.write('e', { kind: 'deleteFlag', key: 'a' }, who)).rejects.toThrow('other')
  })

  it('treats a locked database message as a conflict', async () => {
    const prisma = memoryClient()
    let failures = 1
    const store = new PrismaStore({
      ...prisma,
      $transaction: fn =>
        failures-- > 0 ? Promise.reject(new Error('database is locked')) : prisma.$transaction(fn),
    })
    await store.write('e', { kind: 'putFlag', flag: { key: 'a' } }, who)
    expect(await store.version('e')).toBe('1')
  })
})
