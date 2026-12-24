import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MigrateError, runSqlMigrations } from '../src/index.js'
import type { Control, Runtime } from '../src/index.js'
import { ENGINES, ana, compile, makeRuntime, noSleep, openDb } from './support.js'
import type { Compiled, TestDb } from './support.js'

// The same plan on each engine, with the sync triggers and the SQL migrations of the compiler.
describe.each(ENGINES)('the runtime on $engine, with sync triggers', ({ engine, skip }) => {
  const id = 'trigger_email'
  let db: TestDb
  let compiled: Compiled
  let runtime: Runtime
  let control: Control
  const offset = { ms: 0 }

  const row = async (key: number): Promise<unknown[]> => {
    const [found] = await db.sql(`SELECT email, email_normalized FROM users WHERE id = ${key}`)
    return [found!.email, found!.email_normalized]
  }
  const advance = async (times: number): Promise<void> => {
    for (let n = 0; n < times; n++) await control.advance({ actor: ana })
  }

  beforeEach(async context => {
    if (skip) return context.skip()
    offset.ms = 0
    db = await openDb(engine, 'engines')
    compiled = compile(db, 'sql_normalize_email', {
      id,
      manifest: { policy: { shadowReads: false } as never },
    })
    runtime = makeRuntime(db, compiled.manifest, offset)
    control = runtime.control(id)
    await db.executor.query("INSERT INTO users (email) VALUES (' Old@Example.com ')")
    await control.register(ana)
    await runSqlMigrations(db.executor, db.dir, { phase: 'pre' })
    // Trigger sync needs no code in the app: the writer is ready with no declaration.
    await runtime.heartbeat()
  })
  afterEach(async () => {
    await db?.close()
  })

  it('keeps the two sides equal for a write that does not go through the app', async () => {
    await db.executor.query("INSERT INTO users (id, email) VALUES (102, ' New@Example.com')")
    expect(await row(102)).toEqual([' New@Example.com', 'new@example.com'])
    await db.executor.query("UPDATE users SET email = 'Next@Example.com' WHERE id = 102")
    expect(await row(102)).toEqual(['Next@Example.com', 'next@example.com'])
    // A write to the new side only: the old side follows it.
    await db.executor.query("UPDATE users SET email_normalized = 'only@new.side' WHERE id = 102")
    expect(await row(102)).toEqual(['only@new.side', 'only@new.side'])
    await db.executor.query("INSERT INTO users (id, email_normalized) VALUES (103, 'new@code.io')")
    expect(await row(103)).toEqual(['new@code.io', 'new@code.io'])
    // A write to both sides stays as it is.
    await db.executor.query(
      "UPDATE users SET email = 'A@b.c', email_normalized = 'x@y.z' WHERE id = 102",
    )
    expect(await row(102)).toEqual(['A@b.c', 'x@y.z'])
  })

  it('does not change the old side when the backfill sets the new side', async () => {
    await advance(3)
    expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
    expect(await row(1)).toEqual([' Old@Example.com ', 'old@example.com'])
    await advance(1)
    const checks = await runtime.verifier(id).run()
    expect(checks.map(check => check.mismatches)).toEqual([0, 0])
    expect(await control.advance({ actor: ana })).toMatchObject({ phase: 'reads_ramping' })
  })

  it('needs no dual write call in each phase', async () => {
    await advance(2)
    expect(await runtime.dualWrite(db.executor, id, 1)).toBeNull()
    await db.executor.query("INSERT INTO users (id, email) VALUES (105, ' EVE@example.com')")
    expect((await row(105))[1]).toBe('eve@example.com')
    await db.executor.query("UPDATE users SET email = 'Eva@example.com' WHERE id = 105")
    expect((await row(105))[1]).toBe('eva@example.com')
  })

  it('removes the triggers on a rollback', async () => {
    await control.rollback({ actor: ana })
    await db.executor.query("INSERT INTO users (id, email) VALUES (109, 'No@Sync.io')")
    expect(await row(109)).toEqual(['No@Sync.io', null])
  })

  it('removes the triggers and the old column in the contract migration', async () => {
    await advance(3)
    await runtime.backfillRunner(id, noSleep).run()
    await advance(1)
    await runtime.verifier(id).run()
    await advance(1)
    await control.ramp(100, { actor: ana })
    await control.advance({ actor: ana, approval: 'ben' })
    // After the cut over, a write to the new side with a wrong old side is a mismatch.
    await db.executor.query(
      "UPDATE users SET email = 'wrong@old.side', email_normalized = 'right@new.side' WHERE id = 1",
    )
    const reverse = (await runtime.verifier(id).run('reverse')).at(-1)!
    expect(reverse.mismatches).toBe(1)
    expect(reverse.sampleKeys.map(Number)).toEqual([1])
    await db.executor.query(
      "UPDATE users SET email = ' Old@Example.com ', email_normalized = 'old@example.com' WHERE id = 1",
    )
    await runtime.verifier(id).run('reverse')
    expect(await runtime.tick()).toEqual([
      { id, phase: 'soaking', status: 'active', advanced: true },
    ])
    offset.ms = 25 * 3_600_000
    await runtime.verifier(id).run('reverse')
    runtime.declareCleanup(id)

    // The SQL ledger guard refuses the contract migration before cleanup_merged.
    await expect(runSqlMigrations(db.executor, db.dir, { phase: 'post' })).rejects.toThrow(
      MigrateError,
    )
    expect(await db.columnExists('users', 'email')).toBe(true)
    expect(await db.sql('SELECT version FROM benchdog_sql_migrations ORDER BY version')).toEqual([
      { version: '19700101000000' },
      { version: compiled.expand },
    ])

    await control.advance({ actor: ana, approval: 'ben', attest: { referenceCount: 0 } })
    await runSqlMigrations(db.executor, db.dir, { phase: 'post' })
    expect(await db.columnExists('users', 'email')).toBe(false)
    await runtime.tick()
    expect((await runtime.ledger.find(id))!.phase).toBe('contracted')
    await db.executor.query(
      "INSERT INTO users (id, email_normalized) VALUES (107, 'after@contract.io')",
    )
    const [after] = await db.sql('SELECT email_normalized FROM users WHERE id = 107')
    expect(after!.email_normalized).toBe('after@contract.io')
  })
})
