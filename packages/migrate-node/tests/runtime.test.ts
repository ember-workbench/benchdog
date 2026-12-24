import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  MigrateError,
  backfillProcessor,
  checkManifest,
  databaseSignals,
  loadManifestDir,
  runBackfill,
  runSqlMigrations,
} from '../src/index.js'
import type { Control, Runtime } from '../src/index.js'
import { ENGINES, ana, compile, makeRuntime, noSleep, openDb } from './support.js'
import type { TestDb } from './support.js'

describe.each(ENGINES)('the read path and the automation on $engine', ({ engine, skip }) => {
  const id = 'read_email'
  let db: TestDb
  let runtime: Runtime
  let control: Control

  const toVerifying = async (): Promise<void> => {
    await runSqlMigrations(db.executor, db.dir, { phase: 'pre' })
    await runtime.heartbeat()
    for (let n = 0; n < 3; n++) await control.advance({ actor: ana })
  }

  beforeEach(async context => {
    if (skip) return context.skip()
    db = await openDb(engine, 'runtime')
    const { manifest } = compile(db, 'sql_normalize_email', {
      id,
      manifest: { policy: { shadowReads: true, minSamples: 1, shadowRate: 0.5 } as never },
    })
    runtime = makeRuntime(db, manifest)
    control = runtime.control(id)
    await db.executor.query("INSERT INTO users (email) VALUES ('A@b.c'), ('d@e.f'), ('G@h.i')")
    await control.register(ana)
  })
  afterEach(async () => {
    runtime?.stopHeartbeat()
    await db?.close()
  })

  it('gives one key the same bucket as the Ruby runtime', () => {
    // Zlib.crc32("<id>:<key>") % 100 in Ruby.
    expect(runtime.bucket('split_customer_name', 42)).toBe(15)
    expect(runtime.bucket('normalize_email', 'user-7')).toBe(61)
    expect(runtime.bucket('a', 1)).toBe(30)
    const random = runtime.bucket('a')
    expect(random).toBeGreaterThanOrEqual(0)
    expect(random).toBeLessThan(100)
  })

  it('reads the old side before the verify phase, and does not call the new side', async () => {
    const fresh = vi.fn(() => 'new')
    expect(await runtime.read(id, { old: () => 'old', new: fresh })).toBe('old')
    expect(fresh).not.toHaveBeenCalled()
  })

  it('runs the backfill as a queue job, and moves the reads by the percent', async () => {
    await toVerifying()

    // The queue: a run with a budget that ended puts the next run in the queue.
    const queued: string[] = []
    const budget = backfillProcessor(runtime, {
      ...noSleep,
      budgetSeconds: 0,
      enqueue: next => queued.push(next),
    })
    expect(await budget({ data: { id } })).toEqual({ id, outcome: 'budget', rowsDone: 3 })
    expect(queued).toEqual([id])
    const processor = backfillProcessor(runtime, noSleep)
    expect(await processor({ data: { id } })).toEqual({ id, outcome: 'done', rowsDone: 3 })
    expect((await runtime.ledger.find(id))!.phase).toBe('backfilled')
    expect(await runBackfill(runtime, id, noSleep)).toBe('stopped')

    await control.advance({ actor: ana })
    await runtime.verifier(id).run()

    // Verify: each read is a shadow read. A new side that throws is a mismatch.
    const seen: unknown[][] = []
    runtime.config.onShadow = (...args) => seen.push(args)
    expect(await runtime.read(id, { key: 1, old: async () => 'x', new: async () => 'x' })).toBe('x')
    expect(
      await runtime.read(id, {
        key: 1,
        old: () => ({ at: new Date('2026-01-01T00:00:00Z'), list: [1n] }),
        new: () => ({ list: ['1'], at: '2026-01-01T00:00:00.000000Z' }) as never,
      }),
    ).toMatchObject({ list: [1n] })
    await runtime.read(id, {
      old: () => 'x',
      new: () => {
        throw new Error('no')
      },
    })
    await runtime.flushShadow()
    expect(seen).toEqual([[id, 3, 1]])
    expect((await control.facts()).shadow).toEqual({ compared: 3, mismatches: 1 })

    // Ramp: a key with a bucket below the percent reads the new side.
    await control.advance({ actor: ana })
    await control.ramp(50, { actor: ana, reason: 'half' })
    const sides = new Map<string, number>()
    for (let key = 0; key < 200; key++) {
      const side = await runtime.read(id, { key, old: () => 'old', new: () => 'new' })
      expect(side).toBe(runtime.bucket(id, key) < 50 ? 'new' : 'old')
      sides.set(side, (sides.get(side) ?? 0) + 1)
    }
    expect(sides.get('new')).toBeGreaterThan(60)
    expect(sides.get('old')).toBeGreaterThan(60)
    expect((await runtime.ledger.events(id)).at(-1)).toMatchObject({
      action: 'ramp',
      reason: 'half',
    })

    // The variant setting takes the place of the bucket.
    runtime.config.variant = () => 'new'
    expect(await runtime.read(id, { key: 7, old: () => 'old', new: () => 'new' })).toBe('new')
    runtime.config.variant = undefined
    await control.ramp(0, { actor: ana })

    // The guard of the reads runs in the tick: the shadow reads of the ramp were mismatches.
    const ticked = await runtime.tick()
    expect(ticked).toEqual([{ id, phase: 'verifying', status: 'active', advanced: false }])
  })

  it('does not run the tick for a manifest that is not in the ledger', async () => {
    runtime.register({ ...runtime.manifest(id), id: 'not_in_ledger' })
    expect(await runtime.tick()).toEqual([
      { id, phase: 'planned', status: 'active', advanced: false },
    ])
  })

  it('sends the heartbeat on a timer', async () => {
    runtime.config.heartbeatEvery = 0.01
    runtime.startHeartbeat()
    runtime.startHeartbeat()
    await vi.waitFor(async () => {
      const writers = await runtime.ledger.writers(id, new Date(Date.now() - 60_000))
      expect(writers).toMatchObject([{ service: 'app', build: 'b1', dual_write_ready: true }])
    })
    runtime.stopHeartbeat()
  })

  it('gives the throttle signals of the database', async () => {
    const signals = await databaseSignals(runtime.db)
    if (engine !== 'postgres') return expect(signals).toEqual({})
    expect(signals.lockWaits).toBeTypeOf('number')
    expect(signals.load).toBeGreaterThan(0)
    expect(signals.load).toBeLessThanOrEqual(1)
    runtime.config.signals = async () => ({ observeGuard: 'ok', load: 2 })
    expect(await runtime.signals(runtime.manifest(id))).toMatchObject({
      observeGuard: 'ok',
      load: 2,
      lockWaits: expect.any(Number) as number,
    })
  })

  it('guards a contract migration in code, and marks its end', async () => {
    const planHash = runtime.manifest(id).planHash
    await expect(runtime.guard('none', { phase: 'cleanup_merged', planHash })).rejects.toThrow(
      /is not in the ledger/,
    )
    await db.executor.query("UPDATE benchdog_migrations SET phase = 'cleanup_merged'")
    await expect(runtime.guard(id, { phase: 'cleanup_merged', planHash: 'other' })).rejects.toThrow(
      /not from the plan/,
    )
    expect(await runtime.guard(id, { phase: 'cleanup_merged', planHash })).toBe(true)
    await expect(runtime.contracted(id)).rejects.toThrow(/did not go to the contracted phase/)
    await db.executor.query('ALTER TABLE users DROP COLUMN email')
    await runtime.contracted(id)
    expect((await runtime.ledger.find(id))!.phase).toBe('contracted')
  })
})

describe('the manifests', () => {
  it('reads each lock file of a directory, and refuses a different spec', () => {
    const dir = mkdtempSync(join(tmpdir(), 'benchdog-manifests-'))
    writeFileSync(join(dir, 'b.lock.json'), JSON.stringify({ spec: 1, id: 'b' }))
    writeFileSync(join(dir, 'a.lock.json'), JSON.stringify({ spec: 1, id: 'a' }))
    writeFileSync(join(dir, 'a.cleanup.md'), '')
    expect(loadManifestDir(dir).map(manifest => manifest.id)).toEqual(['a', 'b'])
    expect(loadManifestDir(join(dir, 'none'))).toEqual([])
    expect(() => checkManifest({ spec: 2 })).toThrow(MigrateError)
    expect(() => checkManifest(null)).toThrow(/This package reads spec 1/)
  })
})
