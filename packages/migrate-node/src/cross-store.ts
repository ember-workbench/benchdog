import { compareValues } from '@benchdog-ts/migrate'
import type { Manifest } from '@benchdog-ts/migrate/compiler'

import { num } from './db.js'
import { MigrateError, Refused } from './errors.js'
import type { Row } from './executor.js'
import type { JobRow } from './ledger.js'
import { statementOf } from './manifest.js'
import type { Direction } from './manifest.js'
import { prefixPattern } from './redis.js'
import type { RedisStore } from './redis.js'
import type { Runtime } from './runtime.js'

type Hash = Record<string, string>
type CrossManifest = Manifest & { crossStore: NonNullable<Manifest['crossStore']> }

/** The phases where the SQL side has the authority and the outbox is there. */
export const RELAY_PHASES: readonly string[] = ['cut_over', 'soaking', 'cleanup_merged']
/** The phases that permit the removal of the Redis keys. */
const PURGE_PHASES: readonly string[] = ['contracted', 'closed']

const RELAY_BATCH = 100
const COPY_TRIES = 3

/**
 * The text of a SQL value. Redis has only strings, so the two sides are compared as text.
 * NULL in the database is the same as a hash field that is not there. An empty string is a
 * value: it is not the same as NULL.
 */
export function redisText(value: unknown): string | null {
  if (value == null) return null
  if (typeof value === 'string') return value
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8')
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value as number)
}

const sameHash = (a: Hash, b: Hash): boolean => {
  const names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every(name => a[name] === b[name])
}

/**
 * The two sides of a cross-store plan: Redis hashes with the key `<prefix>:<key>`, and the
 * rows of the target table. The Redis side has the authority until the cut over. Then the
 * SQL side has it, and the outbox table has each write that must go to Redis.
 */
export class CrossStore {
  readonly #runtime: Runtime
  readonly #manifest: CrossManifest

  constructor(runtime: Runtime, manifest: Manifest) {
    if (!manifest.crossStore) {
      throw new MigrateError(`The plan of ${manifest.id} is not a cross-store plan.`)
    }
    this.#runtime = runtime
    this.#manifest = manifest as CrossManifest
  }

  get redis(): RedisStore {
    const { redis } = this.#runtime.config
    if (!redis) {
      throw new MigrateError(
        `The plan of ${this.#manifest.id} has its source in Redis. Give \`redis\` to the config of the runtime.`,
      )
    }
    return redis
  }

  /** The Redis key of a row. */
  redisKey(key: unknown): string {
    return `${this.#manifest.crossStore.prefix}:${String(key as string)}`
  }

  /** The key of the row of a Redis key. */
  keyOf(redisKey: string): string {
    return redisKey.slice(this.#manifest.crossStore.prefix.length + 1)
  }

  /**
   * The dual write while Redis has the authority. It reads the hash of each key and writes
   * the target row. A hash that is not there removes the row, and the ledger keeps a
   * tombstone.
   */
  async syncForward(keys: readonly unknown[]): Promise<void> {
    const { db, ledger } = this.#runtime
    const manifest = this.#manifest
    for (const key of keys) {
      const hash = await this.redis.hGetAll(this.redisKey(key))
      if (Object.keys(hash).length === 0) {
        await this.remove([key])
        continue
      }
      const values = await this.#forwardValues(key, hash)
      await db.run(statementOf(manifest, 'writeTarget'), { ...values, key: String(key) })
      await ledger.clearTombstone(manifest.id, key)
    }
  }

  /** A delete while Redis has the authority: the target row goes, and a tombstone stays. */
  async remove(keys: readonly unknown[]): Promise<void> {
    const { db, ledger } = this.#runtime
    for (const key of keys) {
      await db.run(statementOf(this.#manifest, 'deleteTarget'), { key: String(key) })
      await ledger.tombstone(this.#manifest.id, key)
    }
  }

  /**
   * The dual write while the SQL side has the authority: one outbox row for each key, in the
   * transaction of the write. The relay sends the row of the key to Redis.
   */
  async outboxAdd(keys: readonly unknown[], op: 'upsert' | 'delete'): Promise<void> {
    const { db, ledger } = this.#runtime
    for (const key of keys) {
      await db.run(statementOf(this.#manifest, 'outboxAdd'), {
        key: String(key),
        op,
        at: ledger.stamp(),
      })
    }
  }

  /** The count of the outbox rows that the relay did not send. Zero when the table is gone. */
  async outboxCount(): Promise<number> {
    const { db } = this.#runtime
    if (!(await db.tableExists(this.#manifest.crossStore.outbox))) return 0
    return num((await db.run(statementOf(this.#manifest, 'outboxCount'))).rows[0]?.n)
  }

  /**
   * Sends the pending outbox rows to Redis, in the sequence of their ids. For each key, it
   * reads the target row now: a row goes to the hash, and no row removes the hash. So a row
   * that is sent two times does no harm. It gives the count of the rows that it sent.
   *
   * One relay runs at a time on PostgreSQL and MySQL: a second relay gives 0.
   */
  async relay(): Promise<number> {
    const { db, ledger } = this.#runtime
    const manifest = this.#manifest
    if (!(await db.tableExists(manifest.crossStore.outbox))) return 0
    let total = 0
    for (;;) {
      const sent = await db.transaction(async () => {
        if (!(await this.#lock())) return 0
        try {
          const pending = (
            await db.run(statementOf(manifest, 'outboxPending'), { limit: RELAY_BATCH })
          ).rows
          const done = new Set<string>()
          for (const item of pending) {
            const key = String(item.key)
            if (!done.has(key)) {
              done.add(key)
              const row = (await db.run(statementOf(manifest, 'selectTarget'), { key })).rows[0]
              if (row) await this.#writeHash(key, row)
              else await this.redis.del([this.redisKey(key)])
            }
            await db.run(statementOf(manifest, 'outboxDone'), { at: ledger.stamp(), id: item.id })
          }
          return pending.length
        } finally {
          await this.#unlock()
        }
      })
      total += sent
      if (sent < RELAY_BATCH) return total
    }
  }

  /**
   * One step of the backfill: one SCAN of the keys with the prefix. The cursor of the job is
   * the cursor of SCAN. It gives `done` when the scan ended.
   *
   * SCAN can give a key two times, and it can miss a key that came after the start. The
   * write of a row is an upsert, and the dual write has the new keys.
   */
  async backfillBatch(job: JobRow, size: number): Promise<'done' | 'ran'> {
    const { db, ledger } = this.#runtime
    const cursor = job.cursor === null ? '0' : String(JSON.parse(job.cursor))
    const page = await this.redis.scan(cursor, {
      match: prefixPattern(this.#manifest.crossStore.prefix),
      count: size,
    })
    const done = page.cursor === '0'
    await db.transaction(async () => {
      let rows = 0
      for (const redisKey of new Set(page.keys)) rows += await this.#copy(redisKey)
      await ledger.updateJob(job.id, {
        cursor: JSON.stringify(page.cursor),
        rows_done: job.rows_done + rows,
        batch_size: size,
        status: done ? 'succeeded' : 'running',
        ...(done ? { finished_at: ledger.stamp() } : {}),
        attempts: 0,
        throttle_reason: null,
        last_error: null,
      })
    })
    return done ? 'done' : 'ran'
  }

  /**
   * The full diff. It reads the target rows in key ranges and compares each row with its
   * hash, as text. Then it scans Redis for the keys that have no row. A row with no hash is
   * a mismatch of the forward direction.
   *
   * The reverse diff runs after the cut over. A row passes it when the hash is the reverse
   * transform of the row, or when the row is still the forward transform of the hash.
   *
   * The diff keeps the key of each row in memory for the scan.
   */
  async diff(direction: Direction): Promise<{ compared: number; keys: string[] }> {
    const { db } = this.#runtime
    const { redis } = this
    const manifest = this.#manifest
    const link = manifest.target.key
    const limit = manifest.backfill.batch
    const seen = new Set<string>()
    const bad: string[] = []
    let lo: unknown = null
    for (;;) {
      const name = lo === null ? 'targetRangeFirst' : 'targetRange'
      const { rows } = await db.run(statementOf(manifest, name), { lo, limit })
      if (rows.length === 0) break
      for (const row of rows) {
        const key = String(row[link])
        seen.add(key)
        const hash = await redis.hGetAll(this.redisKey(key))
        if (!(await this.#same(key, row, hash, direction))) bad.push(key)
      }
      lo = rows[rows.length - 1]![link]
    }
    // The Redis keys with no row.
    const missing = new Set<string>()
    let cursor = '0'
    do {
      const page = await redis.scan(cursor, {
        match: prefixPattern(manifest.crossStore.prefix),
        count: limit,
      })
      for (const redisKey of page.keys) {
        const key = this.keyOf(redisKey)
        if (seen.has(key) || missing.has(key)) continue
        // A row that came after the range read is not a mismatch.
        const row = (await db.run(statementOf(manifest, 'selectTarget'), { key })).rows[0]
        if (row) seen.add(key)
        else missing.add(key)
      }
      cursor = page.cursor
    } while (cursor !== '0')
    return { compared: seen.size + missing.size, keys: [...bad, ...missing] }
  }

  /**
   * Removes each Redis key of the plan. The phase must be contracted or closed: the app does
   * not read Redis then, and there is no way back.
   */
  async purge(): Promise<number> {
    const row = await this.#runtime.ledger.find(this.#manifest.id)
    if (!row || !PURGE_PHASES.includes(row.phase) || row.status !== 'active') {
      throw new Refused({ code: 'not_contracted' })
    }
    let removed = 0
    let cursor = '0'
    do {
      const page = await this.redis.scan(cursor, {
        match: prefixPattern(this.#manifest.crossStore.prefix),
        count: 500,
      })
      await this.redis.del(page.keys)
      removed += page.keys.length
      cursor = page.cursor
    } while (cursor !== '0')
    return removed
  }

  /**
   * Copies one hash to its row. A delete that came after the read of the hash has a
   * tombstone with a later time: the hash is not written back, and the copy reads again.
   * After the write, the copy reads the hash again. A hash that changed is written again.
   */
  async #copy(redisKey: string): Promise<number> {
    const { db, ledger } = this.#runtime
    const manifest = this.#manifest
    const key = this.keyOf(redisKey)
    for (let attempt = 0; attempt < COPY_TRIES; attempt++) {
      const readAt = ledger.stamp()
      const hash = await this.redis.hGetAll(redisKey)
      if (Object.keys(hash).length === 0) {
        await db.run(statementOf(manifest, 'deleteTarget'), { key })
        return 0
      }
      const deleted = await ledger.tombstoneAt(manifest.id, key)
      if (deleted !== null && deleted >= readAt) continue
      const values = await this.#forwardValues(key, hash)
      await db.run(statementOf(manifest, 'writeTarget'), { ...values, key })
      if (deleted !== null) await ledger.clearTombstone(manifest.id, key)
      if (sameHash(hash, await this.redis.hGetAll(redisKey))) break
    }
    return 1
  }

  /** The value of each target column, from a hash. */
  async #forwardValues(key: unknown, hash: Hash): Promise<Row> {
    const manifest = this.#manifest
    const mapping = manifest.crossStore.forward
    if (mapping) {
      return Object.fromEntries(
        manifest.target.columns.map(column => [column, hash[mapping[column]!] ?? null]),
      )
    }
    const hook = this.#runtime.hookOf(manifest, 'forward')!
    const row: Row = { [manifest.source.key]: String(key) }
    for (const field of manifest.source.columns) row[field] = hash[field] ?? null
    return this.#runtime.hookValues(manifest, row, hook, 'forward')
  }

  /** The text of each hash field, from a target row. Null removes the field. */
  async #reverseValues(row: Row): Promise<Record<string, string | null>> {
    const manifest = this.#manifest
    const mapping = manifest.crossStore.reverse
    let values: Row
    if (mapping) {
      values = Object.fromEntries(
        manifest.source.columns.map(field => [field, row[mapping[field]!]]),
      )
    } else {
      const hook = this.#runtime.hookOf(manifest, 'reverse')
      if (!hook) throw new MigrateError(`The plan of ${manifest.id} has no reverse transform.`)
      const input = { ...row, [manifest.source.key]: row[manifest.target.key] }
      values = await this.#runtime.hookValues(manifest, input, hook, 'reverse')
    }
    return Object.fromEntries(
      manifest.source.columns.map(field => [field, redisText(values[field])]),
    )
  }

  /** Makes the fields of the plan in the hash equal to the row. Other fields stay. */
  async #writeHash(key: string, row: Row): Promise<void> {
    const set: Hash = {}
    const gone: string[] = []
    for (const [field, value] of Object.entries(await this.#reverseValues(row))) {
      if (value === null) gone.push(field)
      else set[field] = value
    }
    await this.redis.hSet(this.redisKey(key), set)
    await this.redis.hDel(this.redisKey(key), gone)
  }

  async #same(key: string, row: Row, hash: Hash, direction: Direction): Promise<boolean> {
    const { compare, target, source } = this.#manifest
    const forward = async (): Promise<boolean> => {
      if (Object.keys(hash).length === 0) return false
      const values = await this.#forwardValues(key, hash)
      return target.columns.every(column =>
        compareValues(redisText(values[column]), redisText(row[column]), compare),
      )
    }
    if (direction === 'forward') return forward()
    const fields = await this.#reverseValues(row)
    const reverse = source.columns.every(field =>
      compareValues(fields[field] ?? null, hash[field] ?? null, compare),
    )
    return reverse || forward()
  }

  /** One relay at a time. SQLite has one writer at a time. */
  async #lock(): Promise<boolean> {
    const { db } = this.#runtime
    const name = this.#manifest.crossStore.outbox
    if (db.dialect === 'postgres') {
      return (await db.value('SELECT pg_try_advisory_xact_lock(hashtext(?))', [name])) === true
    }
    if (db.dialect === 'mysql') return num(await db.value('SELECT GET_LOCK(?, 0)', [name])) === 1
    return true
  }

  async #unlock(): Promise<void> {
    const { db } = this.#runtime
    if (db.dialect !== 'mysql') return
    await db.value('SELECT RELEASE_LOCK(?)', [this.#manifest.crossStore.outbox])
  }
}
