import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'

import { Redis } from 'ioredis'
import { createClient } from 'redis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import {
  AUTOMATION,
  MigrateError,
  connectRedis,
  ioredisStore,
  nodeRedisStore,
  redisText,
  runSqlMigrations,
} from '../src/index.js'
import type { RedisStore, Runtime } from '../src/index.js'
import {
  ENGINES,
  ana,
  cli,
  compile,
  makeRuntime,
  noSleep,
  openDb,
  phaseOf,
  planOf,
  refused,
  toCutOver,
  toDualWriting,
} from './support.js'
import type { Compiled, TestDb } from './support.js'

type Row = Record<string, unknown>

// The tests start a Redis server of their own on a free port. They do not use a server that
// is there already. With no redis-server binary, the tests do not run.
const BINARY = ['/usr/bin/redis-server', '/usr/local/bin/redis-server'].find(path =>
  existsSync(path),
)

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

describe.skipIf(BINARY === undefined)('a cross-store plan from Redis', () => {
  let server: ChildProcess
  let client: Redis
  let url: string

  beforeAll(async () => {
    const port = await freePort()
    url = `redis://127.0.0.1:${port}`
    server = spawn(
      BINARY!,
      ['--port', String(port), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no'],
      { stdio: 'ignore' },
    )
    // The client tries again until the server is ready.
    client = new Redis(url, { maxRetriesPerRequest: null, retryStrategy: () => 50 })
    client.on('error', () => undefined)
    await client.ping()
  })
  afterAll(async () => {
    client?.disconnect()
    server?.kill()
  })
  beforeEach(async () => {
    await client.flushdb()
  })

  it('reads and writes hashes with the node-redis adapter and the ioredis adapter', async () => {
    const node = createClient({ url })
    await node.connect()
    try {
      for (const store of [nodeRedisStore(node), ioredisStore(client)]) {
        await client.flushdb()
        expect(await store.hGetAll('session:a')).toEqual({})
        await store.hSet('session:a', { user_id: 'u1', data: '{}' })
        await store.hSet('session:b', { user_id: 'u2' })
        await store.hSet('other:c', { user_id: 'u3' })
        await store.hSet('session:a', {})
        await store.hDel('session:a', ['data', 'none'])
        await store.hDel('session:a', [])
        expect({ ...(await store.hGetAll('session:a')) }).toEqual({ user_id: 'u1' })
        const keys: string[] = []
        let cursor = '0'
        do {
          const page = await store.scan(cursor, { match: 'session:*', count: 10 })
          keys.push(...page.keys)
          cursor = page.cursor
        } while (cursor !== '0')
        expect(keys.sort()).toEqual(['session:a', 'session:b'])
        await store.del(['session:a', 'session:b'])
        await store.del([])
        expect(await client.exists('session:a', 'session:b')).toBe(0)
      }
    } finally {
      await node.quit()
    }
  })

  it('connects to the Redis of a URL', async () => {
    const connection = await connectRedis(url)
    try {
      await connection.redis.hSet('session:a', { user_id: 'u1' })
      expect(await connection.redis.hGetAll('session:a')).toEqual({ user_id: 'u1' })
    } finally {
      await connection.close()
    }
  })

  it('compares the two sides as text', () => {
    expect(redisText(null)).toBeNull()
    expect(redisText(undefined)).toBeNull()
    expect(redisText('')).toBe('')
    expect(redisText(12)).toBe('12')
    expect(redisText(10n)).toBe('10')
    expect(redisText(true)).toBe('true')
    expect(redisText(new Date('2026-12-12T07:00:00Z'))).toBe('2026-12-12T07:00:00.000Z')
    expect(redisText({ a: 1 })).toBe('{"a":1}')
  })

  describe.each(ENGINES)('to $engine', ({ engine, skip }) => {
    let db: TestDb
    let runtime: Runtime
    let compiled: Compiled
    let redis: RedisStore
    let id: string
    const offset = { ms: 0 }

    beforeEach(async context => {
      if (skip) return context.skip()
      db = await openDb(engine, 'cross')
      offset.ms = 0
      redis = ioredisStore(client)
    })
    afterEach(async () => {
      await db?.close()
    })

    const start = (manifest: Row = {}): void => {
      id = planOf(engine, 'redis', 'sessions')
      compiled = compile(db, id, {
        manifest: { backfill: { batch: 50, sleepMs: 0 } as never, ...manifest },
      })
      runtime = makeRuntime(db, compiled.manifest, offset, { redis })
    }
    const session = async (key: string): Promise<Row | undefined> =>
      (await db.sql(`SELECT * FROM sessions WHERE id = '${key}'`))[0]
    const count = async (table = 'sessions'): Promise<number> =>
      Number((await db.sql(`SELECT count(*) AS n FROM ${table}`))[0]!.n)
    const pending = async (): Promise<number> =>
      Number(
        (
          await db.sql(
            `SELECT count(*) AS n FROM ${compiled.manifest.crossStore!.outbox} WHERE done_at IS NULL`,
          )
        )[0]!.n,
      )
    /** A write of the app after the cut over: the statement and the outbox row, in one transaction. */
    const write = (sql: string, key: string): Promise<void> =>
      db.executor.transaction(async tx => {
        await tx.query(sql)
        await runtime.dualWrite(tx, id, key)
      })
    const seed = async (rows: number): Promise<void> => {
      const pipeline = client.pipeline()
      for (let n = 1; n <= rows; n++) {
        pipeline.hset(`session:s${n}`, {
          user_id: `u${n}`,
          data: `{"n":${n}}`,
          ...(n % 2 === 0 ? { seen_at: `2026-12-${String((n % 9) + 1).padStart(2, '0')}` } : {}),
        })
      }
      await pipeline.exec()
    }
    const diff = async (
      direction: 'forward' | 'reverse' = 'forward',
    ): Promise<[number, unknown[]]> => {
      const check = (await runtime.verifier(id).run(direction)).find(
        item => item.kind === 'full_diff',
      )!
      return [check.mismatches, [...check.sampleKeys].sort()]
    }

    it('goes from planned to closed', async () => {
      start()
      const control = runtime.control(id)
      await seed(120)
      // A key with a different prefix, and a field that the plan does not have.
      await client.hset('sessions_old:x', { user_id: 'no' })
      await client.hset('session:s1', { theme: 'dark' })
      await toDualWriting(db, runtime, id)
      expect(await count()).toBe(0)

      // Redis has the authority: the dual write reads the hash and writes the row.
      await client.hset('session:new', { user_id: 'ada', data: '{}' })
      expect(await runtime.dualWrite(db.executor, id, 'new')).toBe('forward')
      expect(await session('new')).toEqual({ id: 'new', user_id: 'ada', data: '{}', seen_at: null })
      await client.hset('session:new', { seen_at: 'now' })
      await client.hdel('session:new', 'data')
      await runtime.dualWrite(db.executor, id, ['new'])
      expect(await session('new')).toEqual({
        id: 'new',
        user_id: 'ada',
        data: null,
        seen_at: 'now',
      })

      // A hash that went away removes the row, and the ledger keeps a tombstone.
      await client.del('session:new')
      await runtime.dualWrite(db.executor, id, 'new')
      expect(await session('new')).toBeUndefined()
      expect(await runtime.ledger.tombstones(id)).toEqual(['new'])
      await client.hset('session:new', { user_id: 'ada again' })
      await runtime.dualWrite(db.executor, id, 'new')
      expect((await session('new'))!.user_id).toBe('ada again')
      expect(await runtime.ledger.tombstones(id)).toEqual([])
      await client.del('session:s120')
      expect(await runtime.dualDelete(db.executor, id, 's120')).toBe('forward')
      expect(await runtime.ledger.tombstones(id)).toEqual(['s120'])

      // The backfill scans the keys with the prefix. The cursor is in the job row.
      await control.advance({ actor: ana })
      const first = await runtime.backfillRunner(id, noSleep).run({ maxBatches: 1 })
      if (first === 'budget') {
        const job = (await runtime.ledger.job(id, 'backfill'))!
        expect(job.status).toBe('running')
        expect(JSON.parse(job.cursor!)).not.toBe('0')
        expect(await count()).toBeLessThan(120)
      }
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
      expect(await phaseOf(runtime, id)).toEqual(['backfilled', 'active'])
      expect(await count()).toBe(120)
      expect(await session('s2')).toEqual({
        id: 's2',
        user_id: 'u2',
        data: '{"n":2}',
        seen_at: '2026-12-03',
      })
      expect((await session('s1'))!.seen_at).toBeNull()
      expect(await session('x')).toBeUndefined()
      const job = (await runtime.ledger.job(id, 'backfill'))!
      expect(job).toMatchObject({ status: 'succeeded', rows_total: null })
      expect(job.rows_done).toBeGreaterThanOrEqual(120)

      // The full diff: a row that is not equal, a row with no hash, and a hash with no row.
      await control.advance({ actor: ana })
      expect((await runtime.ledger.find(id))!.finalized_by).toBe('ana')
      await db.executor.query("UPDATE sessions SET data = 'wrong' WHERE id = 's7'")
      await db.executor.query("INSERT INTO sessions (id, user_id) VALUES ('orphan', 'u')")
      await db.executor.query("DELETE FROM sessions WHERE id = 's9'")
      expect(await diff()).toEqual([3, ['orphan', 's7', 's9']])
      await refused('gate_failed', () => control.advance({ actor: ana }), ['offline_mismatches'])
      await db.executor.query("DELETE FROM sessions WHERE id = 'orphan'")
      await runtime.dualWrite(db.executor, id, ['s7', 's9'])
      expect(await cli(runtime, 'verify', id)).toEqual([
        0,
        'full_diff forward: 0 mismatches in 120 rows\n',
      ])

      // The ramp and the cut over.
      await control.advance({ actor: ana })
      await control.ramp(100, { actor: ana })
      await control.advance({ actor: ana, approval: 'ben' })
      expect(await runtime.mode(id)).toMatchObject({ write: 'both', authority: 'new' })

      // The SQL side has the authority: a write adds an outbox row in its transaction.
      await write("UPDATE sessions SET data = 'sql', seen_at = NULL WHERE id = 's2'", 's2')
      await write("INSERT INTO sessions (id, user_id) VALUES ('fresh', 'eve')", 'fresh')
      await db.executor.transaction(async tx => {
        await tx.query("DELETE FROM sessions WHERE id = 's3'")
        expect(await runtime.dualDelete(tx, id, 's3')).toBe('reverse')
      })
      await expect(
        db.executor.transaction(async tx => {
          await runtime.dualWrite(tx, id, 's4')
          throw new Error('the write failed')
        }),
      ).rejects.toThrow('the write failed')
      expect(await pending()).toBe(3)
      expect(await client.hget('session:s2', 'data')).toBe('{"n":2}')
      expect(await diff('reverse')).toEqual([3, ['fresh', 's2', 's3']])
      expect(await control.autoAdvance()).toMatchObject({ phase: 'soaking' })

      // The relay sends each outbox row to Redis, in order. The tick runs it.
      expect(await runtime.relayOutbox(id)).toBe(3)
      expect(await pending()).toBe(0)
      expect(await client.hgetall('session:s2')).toEqual({ user_id: 'u2', data: 'sql' })
      expect(await client.hgetall('session:fresh')).toEqual({ user_id: 'eve' })
      expect(await client.exists('session:s3')).toBe(0)
      // The relay does not remove a field that the plan does not have.
      await write("UPDATE sessions SET data = 'd1' WHERE id = 's1'", 's1')
      await runtime.tick()
      expect(await client.hgetall('session:s1')).toEqual({
        user_id: 'u1',
        data: 'd1',
        theme: 'dark',
      })
      expect(await diff('reverse')).toEqual([0, []])

      // A write that the relay did not send keeps the cleanup gate closed.
      offset.ms = 25 * 3_600_000
      expect(await diff('reverse')).toEqual([0, []])
      runtime.declareCleanup(id)
      await write("UPDATE sessions SET data = 'd1' WHERE id = 's1'", 's1')
      const attest = { referenceCount: 0 }
      expect((await control.facts()).reverseMismatches).toBe(1)
      await refused('gate_failed', () => control.advance({ actor: ana, approval: 'ben', attest }), [
        'reverse_mismatches',
      ])
      expect(await cli(runtime, 'relay', id)).toEqual([0, `${id}: 1 outbox rows sent\n`])
      await control.advance({ actor: ana, approval: 'ben', attest })

      // The Redis keys stay until the contract. The command refuses before it.
      expect(await cli(runtime, 'purge-source', id)).toEqual([1, 'Refused: not_contracted\n'])
      await runSqlMigrations(db.executor, db.dir, { phase: 'post' })
      expect(await runtime.db.tableExists(compiled.manifest.crossStore!.outbox)).toBe(false)
      expect(await runtime.tick()).toEqual([
        { id, phase: 'contracted', status: 'active', advanced: true },
      ])
      expect(await cli(runtime, 'purge-source', id)).toEqual([0, `${id}: 120 keys removed\n`])
      expect(await client.keys('*')).toEqual(['sessions_old:x'])
      await control.advance({
        actor: AUTOMATION,
        attest: { flagArchived: true, scaffoldingRemoved: true },
      })
      expect(await phaseOf(runtime, id)).toEqual(['closed', 'active'])
      expect(await runtime.ledger.eventsValid(id)).toBe(true)
      expect(await count()).toBe(120)
    })

    it('sends the outbox to Redis before a retreat gives the authority back', async () => {
      start()
      await seed(3)
      await toDualWriting(db, runtime, id)
      await toCutOver(runtime, id)
      await write("UPDATE sessions SET data = 'late' WHERE id = 's1'", 's1')
      expect(await pending()).toBe(1)
      await runtime.control(id).retreat({ to: 'verifying', actor: ana })
      expect(await pending()).toBe(0)
      expect(await client.hget('session:s1', 'data')).toBe('late')
      // Redis has the authority again.
      await client.hset('session:s1', { data: 'redis' })
      expect(await runtime.dualWrite(db.executor, id, 's1')).toBe('forward')
      expect((await session('s1'))!.data).toBe('redis')
      expect(await diff()).toEqual([0, []])
    })

    it('runs a hook in each direction', async () => {
      start({
        forwardHook: 'Sessions.toRow',
        reverseHook: 'Sessions.toHash',
        crossStore: { forward: null, reverse: null },
      })
      runtime.hook('Sessions.toRow', row => ({
        user_id: `${String(row.id)}/${String(row.user_id)}`,
        data: row.data,
        seen_at: row.seen_at,
      }))
      runtime.hook('Sessions.toHash', row => ({
        user_id: String(row.user_id).split('/')[1],
        data: row.data,
        seen_at: row.seen_at,
      }))
      await seed(2)
      await toDualWriting(db, runtime, id)
      await toCutOver(runtime, id)
      expect(await session('s1')).toMatchObject({ user_id: 's1/u1', data: '{"n":1}' })
      expect(await diff('reverse')).toEqual([0, []])
      await write("UPDATE sessions SET user_id = 's1/zed', data = NULL WHERE id = 's1'", 's1')
      expect(await diff('reverse')).toEqual([1, ['s1']])
      await runtime.relayOutbox(id)
      expect(await client.hgetall('session:s1')).toEqual({ user_id: 'zed' })
      expect(await diff('reverse')).toEqual([0, []])
    })

    it('does not write back a hash that went away in the backfill', async () => {
      start()
      await seed(4)
      await toDualWriting(db, runtime, id)
      await runtime.control(id).advance({ actor: ana })
      // The delete comes between the read of the hash and the write of the row.
      let deleted = false
      const racing: RedisStore = {
        ...redis,
        hGetAll: async key => {
          const hash = await redis.hGetAll(key)
          if (key === 'session:s2' && !deleted) {
            deleted = true
            await client.del(key)
            // The test has one connection: the delete uses the transaction of the batch.
            await runtime.dualDelete(runtime.db.executor, id, 's2')
          }
          return hash
        },
      }
      runtime.config.redis = racing
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
      expect(deleted).toBe(true)
      expect(await session('s2')).toBeUndefined()
      expect(await count()).toBe(3)
      expect(await runtime.ledger.tombstones(id)).toEqual(['s2'])
    })

    it('needs a Redis in the config', async () => {
      start()
      runtime = makeRuntime(db, compiled.manifest, offset)
      runtime.declareDualWrite(id)
      expect(runtime.dualWriteReady(compiled.manifest)).toBe(false)
      await runtime.control(id).register(ana)
      await expect(runtime.verifier(id).run()).rejects.toThrow(MigrateError)
      await expect(runtime.purgeSource(id)).rejects.toThrow(/not_contracted/)
    })
  })
})
