import { crc32 } from 'node:zlib'

import { behaviour, compareValues } from '@benchdog-ts/migrate'
import type { BackfillSignals, Behaviour, Phase, Status } from '@benchdog-ts/migrate'
import type { Manifest } from '@benchdog-ts/migrate/compiler'

import { BackfillRunner } from './backfill.js'
import type { BackfillOptions } from './backfill.js'
import { AUTOMATION, Control } from './control.js'
import { CrossStore, RELAY_PHASES } from './cross-store.js'
import { Db, num, numOrNull } from './db.js'
import { MigrateError } from './errors.js'
import type { Executor, Row } from './executor.js'
import { Ledger } from './ledger.js'
import {
  capital,
  crossStore,
  hasStatement,
  hookInput,
  loadManifestDir,
  statementOf,
  writesOf,
} from './manifest.js'
import type { Direction } from './manifest.js'
import type { RedisStore } from './redis.js'
import { Verifier } from './verify.js'

/** The phase, the status and the read percent of a migration. */
export interface RuntimeState {
  phase: Phase
  status: Status
  readPercent: number
}

/**
 * A hook transform. It gets the key and the columns that the direction reads, and gives a
 * value for each column that the direction writes.
 */
export type Hook = (row: Row) => Row | Promise<Row>

/** The settings of the runtime. Each one can change after the runtime is made. */
export interface RuntimeConfig {
  /** The directory of the `*.lock.json` files. */
  manifestDir: string
  /** The name and the build of this process, for the writer rows. */
  service: string
  build: string
  /** How long, in seconds, a process keeps the phase of a migration. */
  cacheTtl: number
  /** How long, in seconds, a writer row counts as a live process. */
  writerTtl: number
  /** The time between two heartbeats, in seconds. */
  heartbeatEvery: number
  clock: () => Date
  /** Gives throttle signals for a manifest. They go on top of the signals of the database. */
  signals?: (manifest: Manifest) => BackfillSignals | null | Promise<BackfillSignals | null>
  /** Gives `old`, `shadow`, `new` or null for a key, in place of the percent bucket. */
  variant?: (manifest: Manifest, state: RuntimeState, key: unknown) => string | null
  /**
   * Gets the counts after each batch of shadow reads. Use it to send the mismatch count to
   * Benchdog Observe.
   */
  onShadow?: (id: string, compared: number, mismatches: number) => void
  /**
   * True when the code of this build does not read the old columns of a manifest. The default
   * is the list of `declareCleanup`.
   */
  cleanupDeployed?: (manifest: Manifest) => boolean
  /**
   * The Redis of a cross-store plan: `ioredisStore(client)`, `nodeRedisStore(client)` or an
   * object of your own.
   */
  redis?: RedisStore
  logger?: { warn(message: string): void }
}

export interface RuntimeOptions extends Partial<RuntimeConfig> {
  executor: Executor
  manifests?: readonly Manifest[]
}

export interface ReadOptions<T> {
  /** Reads the old side. */
  old: () => T | Promise<T>
  /** Reads the new side. */
  new: () => T | Promise<T>
  /** The key of the row or of the user. One key gets the same side each time. */
  key?: unknown
}

export interface TickOptions {
  /** False when this process does not write the tables of the app. The default is true. */
  writer?: boolean
}

export interface TickResult {
  id: string
  phase: Phase
  status: Status
  /** True when this step moved the migration to the next phase. */
  advanced: boolean
}

const PLANNED: RuntimeState = { phase: 'planned', status: 'active', readPercent: 0 }
const TERMINAL: readonly Phase[] = ['closed', 'rolled_back']
const FLUSH_COUNT = 100
const FLUSH_MS = 5000

/** The compare rules read JSON values. */
function plain(value: unknown): unknown {
  if (value == null) return null
  if (value instanceof Date) return `${value.toISOString().slice(0, -1)}000Z`
  if (Array.isArray(value)) return value.map(plain)
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]))
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  return String(value as bigint)
}

/**
 * The state of one process: the manifests, the phase cache and the shadow counters. It is the
 * entry point of the runtime.
 *
 *   const runtime = new Runtime({ executor: pgExecutor(pool), manifestDir: 'benchdog/migrate' })
 */
export class Runtime {
  readonly config: RuntimeConfig
  readonly manifests = new Map<string, Manifest>()
  readonly db: Db
  readonly ledger: Ledger
  readonly #cache = new Map<string, { at: number; state: RuntimeState }>()
  readonly #shadow = new Map<string, [compared: number, mismatches: number]>()
  readonly #hooks = new Map<string, Hook>()
  readonly #dualWrite = new Set<string>()
  readonly #cleanup = new Set<string>()
  #shadowAt = performance.now()
  #installed = false
  #timer: ReturnType<typeof setInterval> | undefined

  constructor(options: RuntimeOptions) {
    const { executor, manifests, ...config } = options
    this.config = {
      manifestDir: 'benchdog/migrate',
      service: 'app',
      build: process.env.BENCHDOG_BUILD ?? 'dev',
      cacheTtl: 5,
      writerTtl: 90,
      heartbeatEvery: 30,
      clock: () => new Date(),
      ...config,
    }
    this.db = new Db(executor)
    this.ledger = new Ledger(this.db, () => this.config.clock())
    for (const manifest of manifests ?? []) this.register(manifest)
  }

  register(manifest: Manifest): Manifest {
    this.manifests.set(manifest.id, manifest)
    return manifest
  }

  /** Reads each manifest of a directory. The default is `config.manifestDir`. */
  loadManifests(dir: string = this.config.manifestDir): Manifest[] {
    return loadManifestDir(dir).map(manifest => this.register(manifest))
  }

  manifest(id: string): Manifest {
    const manifest = this.manifests.get(id)
    if (!manifest) {
      throw new MigrateError(
        `No manifest for the migration ${id}. Run \`benchdog migrate compile\`.`,
      )
    }
    return manifest
  }

  control(id: string): Control {
    return new Control(this, this.manifest(id))
  }

  backfillRunner(id: string, options?: BackfillOptions): BackfillRunner {
    return new BackfillRunner(this, this.manifest(id), options)
  }

  verifier(id: string): Verifier {
    return new Verifier(this, this.manifest(id))
  }

  /**
   * The phase, the status and the read percent of a migration, from the cache. A migration
   * that is not in the ledger is in the planned phase: the app uses only the old side.
   */
  async state(id: string): Promise<RuntimeState> {
    const entry = this.#cache.get(id)
    if (entry && performance.now() - entry.at < this.config.cacheTtl * 1000) return entry.state
    return this.freshState(id)
  }

  async freshState(id: string): Promise<RuntimeState> {
    const row = (await this.#ledgerInstalled()) ? await this.ledger.find(id) : undefined
    const state: RuntimeState = row
      ? { phase: row.phase, status: row.status, readPercent: row.read_percent }
      : PLANNED
    this.#cache.set(id, { at: performance.now(), state })
    return state
  }

  /** Removes the cached phase of one migration, or of each migration. */
  expire(id?: string): void {
    if (id === undefined) this.#cache.clear()
    else this.#cache.delete(id)
  }

  /** What the app does now for a migration: the write mode, the authority and the read mode. */
  async mode(id: string, key?: unknown): Promise<Behaviour> {
    const state = await this.state(id)
    return behaviour(state.phase, state.status, this.variant(this.manifest(id), state, key))
  }

  variant(manifest: Manifest, state: RuntimeState, key?: unknown): string | null {
    if (this.config.variant) return this.config.variant(manifest, state, key)
    switch (state.phase) {
      case 'verifying':
        return 'shadow'
      case 'reads_ramping':
        return this.bucket(manifest.id, key) < state.readPercent ? 'new' : 'shadow'
      case 'cut_over':
      case 'soaking':
        return 'new'
      default:
        return null
    }
  }

  /**
   * A number from 0 to 99 for a key: CRC-32 of `<id>:<key>`, modulo 100. A key is in the same
   * bucket each time, in each runtime.
   */
  bucket(id: string, key?: unknown): number {
    if (key == null) return Math.floor(Math.random() * 100)
    return crc32(`${id}:${String(key as string)}`) % 100
  }

  /**
   * Reads a value. `old` and `new` read each side. In the shadow mode the app gets the old
   * value, and the runtime compares it with the new value.
   */
  async read<T>(id: string, options: ReadOptions<T>): Promise<T> {
    const mode = await this.mode(id, options.key)
    if (mode.read === 'new') return options.new()
    const value = await options.old()
    if (mode.read === 'shadow') await this.#shadowCompare(id, value, options.new)
    return value
  }

  /** Writes the shadow counts of this process to the ledger. */
  async flushShadow(): Promise<void> {
    const counts = [...this.#shadow]
    this.#shadow.clear()
    this.#shadowAt = performance.now()
    for (const [id, [compared, mismatches]] of counts) {
      await this.ledger.bump(id, { kind: 'shadow', direction: 'forward', compared, mismatches })
      this.config.onShadow?.(id, compared, mismatches)
    }
  }

  /**
   * Tells the runtime that this build calls `dualWrite` next to each write of the source and
   * target columns of these migrations. The writer row of the process is ready only then.
   * A plan with trigger sync needs no declaration.
   */
  declareDualWrite(...ids: string[]): void {
    for (const id of ids) this.#dualWrite.add(id)
  }

  /** Tells the runtime that this build does not read the old columns of these migrations. */
  declareCleanup(...ids: string[]): void {
    for (const id of ids) this.#cleanup.add(id)
  }

  /** The `cleanup_deployed` fact: the code of this build does not read the old columns. */
  cleanupDeployed(manifest: Manifest): boolean {
    return this.config.cleanupDeployed?.(manifest) ?? this.#cleanup.has(manifest.id)
  }

  /** True when this process does the dual write of a manifest. */
  dualWriteReady(manifest: Manifest): boolean {
    if (manifest.sync.mode === 'trigger') return true
    if (!this.#dualWrite.has(manifest.id)) return false
    if (crossStore(manifest) && !this.config.redis) return false
    return [manifest.forwardHook, manifest.reverseHook].every(
      name => name === null || this.#hooks.has(name),
    )
  }

  /** Adds the function of a hook transform. `name` is the `forwardHook` or the `reverseHook` of a plan. */
  hook(name: string, fn: Hook): void {
    this.#hooks.set(name, fn)
  }

  /** The hook of a direction, or null when the direction uses SQL expressions. */
  hookOf(manifest: Manifest, direction: Direction): Hook | null {
    const name = direction === 'forward' ? manifest.forwardHook : manifest.reverseHook
    if (name === null) return null
    const fn = this.#hooks.get(name)
    if (!fn) {
      throw new MigrateError(
        `The hook ${name} of ${manifest.id} is not there. Add it with runtime.hook(${JSON.stringify(name)}, fn).`,
      )
    }
    return fn
  }

  /**
   * `forward` when the old side has the authority, `reverse` when the new side has it, and
   * null when the app writes one side only or the triggers do the dual write.
   */
  async syncDirection(id: string): Promise<Direction | null> {
    if (this.manifest(id).sync.mode === 'trigger') return null
    const mode = await this.mode(id)
    if (mode.write !== 'both') return null
    return mode.authority === 'old' ? 'forward' : 'reverse'
  }

  /**
   * The dual write of the app mode. Call it after each write of the source or target columns,
   * with the executor of the transaction of that write. It makes the side without the
   * authority equal to the side with the authority, for one key or for a list of keys.
   *
   * A plan with two tables has the same call for a write to each table. The key is the key
   * of the source row: the target row has it in its link column. For a new target row of a
   * `move_field` plan, call it too: the row gets the value of its source row.
   *
   * A cross-store plan has Redis as its source. While Redis has the authority, the call
   * reads the hash of the key and writes the row. A hash that is not there removes the row.
   * After the cut over, the call adds an outbox row: call it in the transaction of the write.
   *
   * It gives the direction, or null when the phase needs no dual write.
   */
  dualWrite(executor: Executor, id: string, key: unknown): Promise<Direction | null> {
    // Each statement goes to the executor of the caller, also the read of the phase: a
    // database with one connection has no second connection for it.
    return this.db.using(executor, async () => {
      const direction = await this.syncDirection(id)
      if (direction === null) return null
      const manifest = this.manifest(id)
      const keys: unknown[] = Array.isArray(key) ? key : [key]
      if (crossStore(manifest)) {
        const store = new CrossStore(this, manifest)
        if (direction === 'forward') await store.syncForward(keys)
        else await store.outboxAdd(keys, 'upsert')
        return direction
      }
      const hook = this.hookOf(manifest, direction)
      const name = `sync${capital(direction)}`
      if (hook === null && !hasStatement(manifest, name)) return null
      for (const one of keys) {
        if (hook === null) {
          await this.db.run(statementOf(manifest, name), { key: one })
          continue
        }
        const row = (await this.db.run(statementOf(manifest, 'lockKey'), { key: one })).rows[0]
        if (row) await this.writeHook(manifest, row, hook, direction)
      }
      return direction
    })
  }

  /**
   * The dual write of a delete. Call it after the delete of a row of the side with the
   * authority, with the executor of the transaction of that delete. It removes the row of
   * the other side, and the ledger keeps a tombstone for the key.
   *
   * A `table_rewrite` plan and a cross-store plan need it. A plan with one table and a
   * `move_field` plan have no row to remove: the call does nothing and gives null.
   *
   * It gives the direction, or null when it removed nothing.
   */
  dualDelete(executor: Executor, id: string, key: unknown): Promise<Direction | null> {
    return this.db.using(executor, async () => {
      const direction = await this.syncDirection(id)
      if (direction === null) return null
      const manifest = this.manifest(id)
      const keys: unknown[] = Array.isArray(key) ? key : [key]
      if (crossStore(manifest)) {
        const store = new CrossStore(this, manifest)
        if (direction === 'forward') await store.remove(keys)
        else await store.outboxAdd(keys, 'delete')
        return direction
      }
      const name = direction === 'forward' ? 'deleteTarget' : 'deleteSource'
      if (!hasStatement(manifest, name)) return null
      for (const one of keys) {
        await this.db.run(statementOf(manifest, name), { key: one })
        await this.ledger.tombstone(id, one)
      }
      return direction
    })
  }

  /**
   * Sends the pending outbox rows of a cross-store plan to Redis. `tick` runs it after the
   * cut over. It gives the count of the rows that it sent.
   */
  relayOutbox(id: string): Promise<number> {
    return new CrossStore(this, this.manifest(id)).relay()
  }

  /**
   * Removes the Redis keys of a cross-store plan. The phase must be contracted or closed.
   * It gives the count of the keys.
   */
  purgeSource(id: string): Promise<number> {
    return new CrossStore(this, this.manifest(id)).purge()
  }

  /** Writes the result of a hook to one row. `row` has the key and the columns of both sides. */
  async writeHook(manifest: Manifest, row: Row, hook: Hook, direction: Direction): Promise<void> {
    const values = await this.hookValues(manifest, row, hook, direction)
    const statement = statementOf(manifest, direction === 'forward' ? 'writeTarget' : 'writeSource')
    await this.db.run(statement, { ...values, key: row[manifest.source.key] })
  }

  /** The values that a hook gives for the columns that the direction writes. */
  async hookValues(manifest: Manifest, row: Row, hook: Hook, direction: Direction): Promise<Row> {
    const values = await hook(hookInput(manifest, row, direction))
    const out: Row = {}
    for (const column of writesOf(manifest, direction)) {
      if (values == null || !(column in values)) {
        throw new MigrateError(`The hook of ${manifest.id} gave no value for ${column}.`)
      }
      out[column] = values[column]
    }
    return out
  }

  /** Tells the ledger that this process is live, for each migration that did not end. */
  async heartbeat(): Promise<void> {
    if (!(await this.#ledgerInstalled())) return
    for (const row of await this.ledger.all()) {
      if (TERMINAL.includes(row.phase)) continue
      const manifest = this.manifests.get(row.id)
      const ready =
        manifest !== undefined &&
        manifest.planHash === row.plan_hash &&
        this.dualWriteReady(manifest)
      await this.ledger.heartbeat(row.id, this.config.service, this.config.build, ready)
    }
    await this.flushShadow()
    await this.guardReads()
  }

  /** Runs the guard of the reads for each migration that this process has. */
  async guardReads(): Promise<void> {
    for (const manifest of this.manifests.values()) {
      if (await this.ledger.find(manifest.id)) await new Control(this, manifest).guardReads()
    }
  }

  /** Starts a heartbeat each `config.heartbeatEvery` seconds. The timer does not keep the process live. */
  startHeartbeat(): void {
    if (this.#timer) return
    const beat = (): void => {
      this.heartbeat().catch((error: unknown) => {
        this.config.logger?.warn(`Benchdog Migrate: the heartbeat failed: ${message(error)}`)
      })
    }
    beat()
    this.#timer = setInterval(beat, this.config.heartbeatEvery * 1000)
    this.#timer.unref()
  }

  stopHeartbeat(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = undefined
  }

  /**
   * One step of the automation, for a cron or for a queue worker. It sends the heartbeat,
   * runs the guard of the reads, and takes each edge that automation can take.
   *
   * A contract migration in plain SQL cannot write a ledger event. When the phase is
   * `cleanup_merged` and the source columns are not in the table, this step moves the
   * migration to `contracted`.
   *
   * After the cut over of a cross-store plan, this step sends the outbox rows to Redis.
   *
   * A process that does not write the tables of the app, for example a cron command, gives
   * `writer: false`. Then the step adds no writer row: a row that is not ready closes the
   * gate `writers_ready`.
   */
  async tick(options: TickOptions = {}): Promise<TickResult[]> {
    if (options.writer === false) {
      if (!(await this.#ledgerInstalled())) return []
      await this.flushShadow()
      await this.guardReads()
    } else {
      await this.heartbeat()
    }
    const results: TickResult[] = []
    for (const manifest of this.manifests.values()) {
      try {
        const row = await this.ledger.find(manifest.id)
        if (!row || TERMINAL.includes(row.phase)) continue
        if (crossStore(manifest) && RELAY_PHASES.includes(row.phase)) {
          await this.relayOutbox(manifest.id)
        }
        const moved = await new Control(this, manifest).autoAdvance()
        results.push({
          id: manifest.id,
          phase: moved?.phase ?? row.phase,
          status: moved?.status ?? row.status,
          advanced: moved !== null,
        })
      } catch (error) {
        this.config.logger?.warn(
          `Benchdog Migrate: the tick of ${manifest.id} failed: ${message(error)}`,
        )
      }
    }
    return results
  }

  /**
   * The ledger guard of a contract migration in code. It stops a drop that the phase does not
   * permit. A SQL contract migration has the same guard as SQL.
   */
  async guard(id: string, expected: { phase: Phase; planHash: string }): Promise<true> {
    const row = await this.ledger.find(id)
    if (!row) {
      throw new MigrateError(
        `Benchdog Migrate: ${id} is not in the ledger. Do not drop the old columns.`,
      )
    }
    if (row.phase !== expected.phase || row.status !== 'active') {
      throw new MigrateError(
        `Benchdog Migrate: ${id} is in the phase ${row.phase} (${row.status}). The contract needs the phase ${expected.phase}.`,
      )
    }
    if (row.plan_hash !== expected.planHash) {
      throw new MigrateError(
        `Benchdog Migrate: the contract migration of ${id} is not from the plan in the ledger.`,
      )
    }
    return true
  }

  /** The end of a contract migration: the phase goes to contracted. */
  async contracted(id: string): Promise<void> {
    this.expire(id)
    if ((await this.control(id).autoAdvance()) === null) {
      throw new MigrateError(`Benchdog Migrate: ${id} did not go to the contracted phase.`)
    }
  }

  /** The throttle signals: the signals of the database, then the signals of the config. */
  async signals(manifest: Manifest): Promise<BackfillSignals> {
    const base = await databaseSignals(this.db)
    const more = this.config.signals ? await this.config.signals(manifest) : null
    return { ...base, ...more }
  }

  async #ledgerInstalled(): Promise<boolean> {
    if (!this.#installed) this.#installed = await this.ledger.installed()
    return this.#installed
  }

  async #shadowCompare<T>(id: string, value: T, read: () => T | Promise<T>): Promise<void> {
    // A new side that throws is a mismatch.
    const match = await Promise.resolve()
      .then(read)
      .then(fresh => compareValues(plain(value), plain(fresh), this.manifest(id).compare))
      .catch(() => false)
    const counts = this.#shadow.get(id) ?? [0, 0]
    counts[0] += 1
    if (!match) counts[1] += 1
    this.#shadow.set(id, counts)
    let total = 0
    for (const [compared] of this.#shadow.values()) total += compared
    if (total >= FLUSH_COUNT || performance.now() - this.#shadowAt >= FLUSH_MS) {
      await this.flushShadow()
    }
  }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * The throttle signals that the database gives. Only PostgreSQL has them. A failure gives no
 * signals: a signal that is not there does not stop the backfill.
 */
export async function databaseSignals(db: Db): Promise<BackfillSignals> {
  if (db.dialect !== 'postgres') return {}
  try {
    // A savepoint: a failure here does not abort the transaction of the caller.
    return await db.transaction(async () => {
      const lag = numOrNull(
        await db.value(
          'SELECT max(extract(epoch FROM replay_lag) * 1000) FROM pg_stat_replication',
        ),
      )
      const waits = num(
        await db.value("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'"),
      )
      // The load is the part of the connection limit that runs a statement now.
      const load = numOrNull(
        await db.value(
          "SELECT (SELECT count(*) FROM pg_stat_activity WHERE state = 'active')::float8 / " +
            "current_setting('max_connections')::float8",
        ),
      )
      return {
        ...(lag === null ? {} : { replicationLagMs: lag }),
        lockWaits: waits,
        ...(load === null ? {} : { load }),
      }
    })
  } catch {
    return {}
  }
}

export { AUTOMATION }
