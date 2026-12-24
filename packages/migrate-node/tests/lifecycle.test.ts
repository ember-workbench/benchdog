import { PHASES } from '@benchdog-ts/migrate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AUTOMATION, BackfillRunner, MigrateError, runSqlMigrations } from '../src/index.js'
import type { Control, Runtime } from '../src/index.js'
import {
  ENGINES,
  ana,
  cli,
  compile,
  makeRuntime,
  noSleep,
  openDb,
  phaseOf,
  refused,
  splitName,
} from './support.js'
import type { Compiled, TestDb } from './support.js'

const HOOK = 'Customers::SplitName'

describe.each(ENGINES)('the runtime on $engine', ({ engine, skip }) => {
  let db: TestDb

  beforeEach(async context => {
    if (skip) return context.skip()
    db = await openDb(engine, 'lifecycle')
  })
  afterEach(async () => {
    await db?.close()
  })

  const count = async (where: string): Promise<number> =>
    Number((await db.sql(`SELECT count(*) AS n FROM customers WHERE ${where}`))[0]!.n)

  describe('split_customer_name: a hook forward, an expression in reverse', () => {
    const id = 'split_customer_name'
    const offset = { ms: 0 }
    let compiled: Compiled
    let runtime: Runtime
    let control: Control

    /** A write of the app: the statement, then the dual write, in one transaction. */
    const write = (sql: string, key?: number): Promise<number> =>
      db.executor.transaction(async tx => {
        await tx.query(sql)
        const last = await tx.query('SELECT max(id) AS id FROM customers')
        const written = key ?? Number(last.rows[0]!.id)
        await runtime.dualWrite(tx, id, written)
        return written
      })
    const customer = async (key: number): Promise<Record<string, unknown>> =>
      (await db.sql(`SELECT * FROM customers WHERE id = ${key}`))[0]!

    beforeEach(() => {
      offset.ms = 0
      compiled = compile(db, id, {
        // SQLite has no signal for the replication lag or for the lock waits.
        edit: text => text.replace(/throttle: \[[^\]]*\]/, 'throttle: [observe_guard, fixed]'),
        manifest: {
          backfill: { batch: 100, sleepMs: 0 } as never,
          policy: { minSamples: 3 } as never,
        },
      })
      runtime = makeRuntime(db, compiled.manifest, offset)
      runtime.hook(HOOK, splitName)
      control = runtime.control(id)
    })

    it('goes from planned to closed', async () => {
      for (let n = 1; n <= 250; n++) {
        await db.executor.query(`INSERT INTO customers (name) VALUES ('First${n} Last${n}')`)
      }
      expect((await cli(runtime, 'plan'))[0]).toBe(0)
      expect(await phaseOf(runtime, id)).toEqual(['planned', 'active'])

      // Expand. The pre phase does not run the contract migration.
      await refused('gate_failed', () => control.advance({ actor: ana }), ['expand_applied'])
      const pre = await runSqlMigrations(db.executor, db.dir, { phase: 'pre' })
      expect(pre.ran.map(file => file.version)).toEqual([compiled.expand])
      expect(pre.skipped.map(file => file.version)).toEqual([compiled.contract])
      await control.advance({ actor: ana })
      const old = await write("INSERT INTO customers (name) VALUES ('Old Only')")
      expect((await customer(old)).first_name).toBeNull()

      // Dual write: the gate needs a live writer that does the dual write.
      await refused('gate_failed', () => control.advance({ actor: ana }), ['writers_ready'])
      await refused('person_required', () => control.advance({ actor: AUTOMATION }))
      await runtime.heartbeat()
      await refused('gate_failed', () => control.advance({ actor: ana }), ['writers_ready'])
      runtime.declareDualWrite(id)
      await runtime.heartbeat()
      await control.advance({ actor: ana })
      const ada = await write("INSERT INTO customers (name) VALUES ('Ada Lovelace')")
      expect(await customer(ada)).toMatchObject({ first_name: 'Ada', last_name: 'Lovelace' })
      await write(`UPDATE customers SET name = 'Mary Shelley' WHERE id = ${ada}`, ada)
      expect((await customer(ada)).last_name).toBe('Shelley')

      // Backfill.
      await control.advance({ actor: ana })
      expect(await runtime.backfillRunner(id, noSleep).run({ maxBatches: 1 })).toBe('budget')
      expect(await count('first_name IS NULL')).toBeGreaterThan(100)
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
      expect(await phaseOf(runtime, id)).toEqual(['backfilled', 'active'])
      expect(await count('first_name IS NULL')).toBe(0)
      expect((await customer(old)).last_name).toBe('Only')
      const job = await runtime.ledger.job(id, 'backfill')
      expect(job).toMatchObject({ status: 'succeeded', rows_done: 252, rows_total: 252 })

      // Verify: shadow reads and the offline checks.
      await control.advance({ actor: ana })
      expect((await runtime.ledger.find(id))!.finalized_by).toBe('ana')
      await refused('gate_failed', () => control.advance({ actor: ana }), [
        'invariants_passed',
        'full_diff_passed',
        'shadow_mismatches',
      ])
      for (let n = 0; n < 4; n++) {
        const row = await customer(ada)
        const value = await runtime.read(id, {
          key: ada,
          old: () => row.name,
          new: () => `${String(row.first_name)} ${String(row.last_name)}`,
        })
        expect(value).toBe('Mary Shelley')
      }
      await runtime.flushShadow()
      expect((await control.facts()).shadow).toEqual({ compared: 4, mismatches: 0 })
      expect(await cli(runtime, 'verify', id)).toEqual([
        0,
        'invariant invariant1: 0 mismatches in 252 rows\nfull_diff forward: 0 mismatches in 252 rows\n',
      ])

      // Ramp and cut over. The cut over needs a second person.
      await control.advance({ actor: ana })
      expect((await runtime.mode(id, 1)).read).toBe('shadow')
      await refused('gate_failed', () => control.advance({ actor: ana, approval: 'ben' }), [
        'reads_at_100',
      ])
      await control.ramp(100, { actor: ana })
      expect((await runtime.mode(id, 1)).read).toBe('new')
      await refused('approval_required', () => control.advance({ actor: ana }))
      await refused('self_approval', () => control.advance({ actor: ana, approval: 'ana' }))
      await control.advance({ actor: ana, approval: 'ben' })
      expect(await runtime.mode(id)).toMatchObject({ write: 'both', authority: 'new', read: 'new' })

      // The new side has the authority: the reverse dual write keeps the old column.
      await write(
        `UPDATE customers SET first_name = 'Emmy', last_name = 'Noether' WHERE id = ${ada}`,
        ada,
      )
      expect((await customer(ada)).name).toBe('Emmy Noether')
      expect(await control.autoAdvance()).toBeNull()
      expect((await cli(runtime, 'verify', id, '--direction', 'reverse'))[0]).toBe(0)
      expect(await control.autoAdvance()).toMatchObject({ phase: 'soaking' })

      // Soak, then the cleanup.
      const attest = { referenceCount: 0 }
      await refused('gate_failed', () => control.advance({ actor: ana, approval: 'ben', attest }), [
        'soak_elapsed',
        'reverse_mismatches',
        'cleanup_deployed',
      ])
      offset.ms = 25 * 3_600_000
      await runtime.verifier(id).run('reverse')
      runtime.declareCleanup(id)

      // The contract migration has the ledger guard: it refuses before cleanup_merged.
      await expect(
        runtime.guard(id, { phase: 'cleanup_merged', planHash: compiled.manifest.planHash }),
      ).rejects.toThrow(/soaking/)
      await expect(runSqlMigrations(db.executor, db.dir, { phase: 'post' })).rejects.toThrow(
        MigrateError,
      )
      expect(await db.columnExists('customers', 'name')).toBe(true)
      expect(await runtime.tick()).toEqual([
        { id, phase: 'soaking', status: 'active', advanced: false },
      ])

      await control.advance({ actor: ana, approval: 'ben', attest })
      expect(await runtime.mode(id)).toMatchObject({ write: 'new', read: 'new' })
      expect(await runtime.tick()).toEqual([
        { id, phase: 'cleanup_merged', status: 'active', advanced: false },
      ])

      // Contract: the SQL migration cannot write the ledger. The tick moves the phase.
      const post = await runSqlMigrations(db.executor, db.dir, { phase: 'post' })
      expect(post.ran.map(file => file.version)).toEqual([compiled.contract])
      expect(await db.columnExists('customers', 'name')).toBe(false)
      expect(await phaseOf(runtime, id)).toEqual(['cleanup_merged', 'active'])
      expect(await runtime.tick()).toEqual([
        { id, phase: 'contracted', status: 'active', advanced: true },
      ])
      expect(await phaseOf(runtime, id)).toEqual(['contracted', 'active'])
      expect((await cli(runtime, 'advance', id, '--automation'))[0]).toBe(1)
      expect(
        await cli(
          runtime,
          'advance',
          id,
          '--automation',
          '--flag-archived',
          '--scaffolding-removed',
        ),
      ).toEqual([0, 'closed (active)\n'])

      // The audit trail.
      const all = await runtime.ledger.events(id)
      expect(all.filter(event => event.action === 'ramp')).toHaveLength(1)
      const events = all.filter(event => event.action !== 'ramp')
      expect(events.map(event => event.to_phase)).toEqual(['planned', ...PHASES.slice(1)])
      expect(events.find(event => event.to_phase === 'cut_over')!.approved_by).toBe('ben')
      expect(events.find(event => event.to_phase === 'contracted')!.actor_kind).toBe('automation')
      expect(await runtime.ledger.eventsValid(id)).toBe(true)
      const [code, text] = await cli(runtime, 'events', id)
      expect(code).toBe(0)
      expect(text).toContain('The audit trail is whole.')
      await db.executor.query(
        "UPDATE benchdog_migration_events SET actor_id = 'eve' WHERE to_phase = 'cut_over'",
      )
      expect(await runtime.ledger.eventsValid(id)).toBe(false)
      expect((await cli(runtime, 'status', id, '--json'))[0]).toBe(0)
      expect((await cli(runtime, 'status'))[1]).toMatch(
        /^split_customer_name\s+closed\s+active\s+read 100%\n$/,
      )
    })

    const toBackfilling = async (): Promise<void> => {
      await control.register(ana)
      await runSqlMigrations(db.executor, db.dir, { phase: 'pre' })
      runtime.declareDualWrite(id)
      await runtime.heartbeat()
      for (let n = 0; n < 3; n++) await control.advance({ actor: ana })
    }

    it('stops the backfill after three failures, and a person starts it again', async () => {
      await db.executor.query("INSERT INTO customers (name) VALUES ('A B'), ('C D')")
      await toBackfilling()
      const hook = vi.fn(splitName).mockImplementation(() => {
        throw new Error('no')
      })
      runtime.hook(HOOK, hook)
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('failed')
      expect(hook).toHaveBeenCalledTimes(3)
      expect(await phaseOf(runtime, id)).toEqual(['backfilling', 'failed'])
      expect((await runtime.ledger.job(id, 'backfill'))!.last_error).toBe('Error: no')
      expect(await count('first_name IS NOT NULL')).toBe(0)
      runtime.hook(HOOK, splitName)
      await refused('person_required', () => control.change('retry', { actor: AUTOMATION }))
      await control.change('retry', { actor: ana })
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
      expect(await count('first_name IS NULL')).toBe(0)
    })

    it('pauses the backfill when the Observe guard shows harm', async () => {
      runtime.config.signals = () => ({ observeGuard: 'harm' })
      await db.executor.query("INSERT INTO customers (name) VALUES ('A B')")
      await toBackfilling()
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('paused')
      expect(await phaseOf(runtime, id)).toEqual(['backfilling', 'paused'])
      expect((await runtime.ledger.job(id, 'backfill'))!.throttle_reason).toBe('observe_guard')
      expect(await runtime.backfillRunner(id).run()).toBe('stopped')
    })

    it('waits on a throttle signal, sleeps between batches and stops at the time budget', async () => {
      await db.executor.query("INSERT INTO customers (name) VALUES ('A B')")
      await toBackfilling()
      const manifest = runtime.manifests.get(id)!
      const throttled = {
        ...manifest,
        backfill: { ...manifest.backfill, throttle: ['load', 'fixed'], sleepMs: 7, backoffMs: 3 },
      } as typeof manifest
      const sleeps: number[] = []
      const runner = new BackfillRunner(runtime, throttled, { sleep: ms => void sleeps.push(ms) })
      const signals = vi.spyOn(runtime, 'signals').mockResolvedValueOnce({ load: 1e9 })
      expect(await runner.run({ budgetSeconds: 0 })).toBe('budget')
      expect(sleeps).toEqual([3])
      expect((await runtime.ledger.job(id, 'backfill'))!.throttle_reason).toBe('load')
      expect(await count('first_name IS NOT NULL')).toBe(0)
      signals.mockResolvedValue({})
      expect(await runner.run()).toBe('done')
      expect(sleeps).toEqual([3, 7])
      expect(await count('first_name IS NULL')).toBe(0)
    })

    it('runs the reverse diff on the rows of a table', async () => {
      await db.executor.query("INSERT INTO customers (name) VALUES ('A B'), ('C D')")
      await toBackfilling()
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
      const clean = await runtime.verifier(id).run('reverse')
      expect(clean).toMatchObject([
        { kind: 'full_diff', direction: 'reverse', rowsCompared: 2, mismatches: 0, sampleKeys: [] },
      ])
      await db.executor.query("UPDATE customers SET first_name = 'Z' WHERE name = 'C D'")
      const dirty = await runtime.verifier(id).run('reverse')
      expect(dirty[0]).toMatchObject({ mismatches: 1, sampleKeys: [2] })
    })

    it('does not count a writer that does no dual write, and rolls back', async () => {
      await control.register(ana)
      await runSqlMigrations(db.executor, db.dir, { phase: 'pre' })
      await control.advance({ actor: ana })
      runtime.declareDualWrite(id)
      await runtime.ledger.heartbeat(id, 'app', 'b0', false)
      await runtime.heartbeat()
      await refused('gate_failed', () => control.advance({ actor: ana }), ['writers_ready'])
      await control.rollback({ actor: ana, reason: 'not now' })
      expect(await phaseOf(runtime, id)).toEqual(['rolled_back', 'active'])
      const key = await write("INSERT INTO customers (name) VALUES ('A B')")
      expect((await customer(key)).first_name).toBeNull()
      await refused('terminal', () => control.advance({ actor: ana }))
    })

    it('does not count a writer that has no function for the hook', async () => {
      const bare = makeRuntime(db, compiled.manifest)
      bare.declareDualWrite(id)
      expect(bare.dualWriteReady(compiled.manifest)).toBe(false)
      expect(() => bare.hookOf(compiled.manifest, 'forward')).toThrow(/runtime\.hook/)
      expect(runtime.dualWriteReady(compiled.manifest)).toBe(false)
      runtime.declareDualWrite(id)
      expect(runtime.dualWriteReady(compiled.manifest)).toBe(true)
    })
  })

  describe('normalize_email: expressions in both directions, the app does the dual write', () => {
    const id = 'app_normalize_email'
    let runtime: Runtime
    let control: Control

    const write = (sql: string, key?: number): Promise<number> =>
      db.executor.transaction(async tx => {
        await tx.query(sql)
        const last = await tx.query('SELECT max(id) AS id FROM users')
        const written = key ?? Number(last.rows[0]!.id)
        await runtime.dualWrite(tx, id, written)
        return written
      })
    const normalized = async (): Promise<unknown[]> =>
      (await db.sql('SELECT email_normalized FROM users ORDER BY id')).map(
        row => row.email_normalized,
      )

    beforeEach(async () => {
      const compiled = compile(db, 'sql_normalize_email', {
        id,
        edit: text => text.replace('sync: { mode: trigger }', 'sync: { mode: app }'),
        manifest: { policy: { shadowReads: false } as never },
      })
      runtime = makeRuntime(db, compiled.manifest)
      runtime.declareDualWrite(id)
      control = runtime.control(id)
      await db.executor.query(
        "INSERT INTO users (email) VALUES (' Ana@Example.com '), ('ben@example.com')",
      )
      await control.register(ana)
      await runSqlMigrations(db.executor, db.dir, { phase: 'pre' })
      await runtime.heartbeat()
      await control.advance({ actor: ana })
      await control.advance({ actor: ana })
    })

    it('writes both sides in the database, and finds a row that breaks an invariant', async () => {
      const eve = await write("INSERT INTO users (email) VALUES (' EVE@example.com')")
      expect((await normalized())[2]).toBe('eve@example.com')
      // A bulk write: the dual write takes the list of the keys.
      await db.executor.transaction(async tx => {
        await tx.query('UPDATE users SET email = upper(email)')
        expect(await runtime.dualWrite(tx, id, [eve])).toBe('forward')
      })
      expect((await normalized())[2]).toBe('eve@example.com')

      await control.advance({ actor: ana })
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
      expect(await normalized()).toEqual(['ana@example.com', 'ben@example.com', 'eve@example.com'])
      await control.advance({ actor: ana })

      const bad = await db.executor.transaction(async tx => {
        await tx.query("INSERT INTO users (email) VALUES ('N/A')")
        const key = Number((await tx.query('SELECT max(id) AS id FROM users')).rows[0]!.id)
        await tx.query(`UPDATE users SET email_normalized = 'N/A' WHERE id = ${key}`)
        return key
      })
      const checks = await runtime.verifier(id).run()
      expect(checks.map(check => check.mismatches)).toEqual([1, 1])
      expect(checks[0]!.sampleKeys.map(Number)).toEqual([bad])
      await refused('gate_failed', () => control.advance({ actor: ana }), [
        'invariants_passed',
        'offline_mismatches',
      ])

      // Back to the backfill: a new job, and the old checks do not count.
      await db.executor.query(`DELETE FROM users WHERE id = ${bad}`)
      await control.retreat({ to: 'backfilling', actor: ana })
      expect((await runtime.ledger.jobs(id, 'backfill')).map(job => job.status)).toEqual([
        'cancelled',
        'pending',
      ])
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
      await control.advance({ actor: ana })
      await refused('gate_failed', () => control.advance({ actor: ana }), ['invariants_passed'])
      await runtime.verifier(id).run()
      await control.advance({ actor: ana })
      expect(await phaseOf(runtime, id)).toEqual(['reads_ramping', 'active'])
    })

    it('keeps the dual write and refuses an advance while the migration is paused', async () => {
      expect(await phaseOf(runtime, id)).toEqual(['dual_writing', 'active'])
      await control.change('pause', { actor: ana })
      await write("INSERT INTO users (email) VALUES ('X@y.z')")
      expect((await normalized())[2]).toBe('x@y.z')
      await refused('not_active', () => control.advance({ actor: ana }))
      await control.change('resume', { actor: ana })
      expect(await phaseOf(runtime, id)).toEqual(['dual_writing', 'active'])
    })

    it('does no dual write in a phase that writes one side', async () => {
      const fresh = compile(db, 'sql_normalize_email', {
        id: 'other_email',
        edit: text =>
          text
            .replace('sync: { mode: trigger }', 'sync: { mode: app }')
            .replaceAll('email_normalized', 'email_lower'),
      })
      const other = makeRuntime(db, fresh.manifest)
      expect(await other.dualWrite(db.executor, 'other_email', 1)).toBeNull()
      expect(() => other.manifest('none')).toThrow(/No manifest/)
    })
  })
})
