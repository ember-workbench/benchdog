import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AUTOMATION, runSqlMigrations } from '../src/index.js'
import type { Runtime } from '../src/index.js'
import {
  ENGINES,
  ana,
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

// The plans with two tables: a field that moves to a different table, and a table rewrite.
describe.each(ENGINES)('the runtime with two tables on $engine', ({ engine, skip }) => {
  let db: TestDb
  let runtime: Runtime
  let compiled: Compiled
  let id: string
  const offset = { ms: 0 }

  beforeEach(async context => {
    if (skip) return context.skip()
    db = await openDb(engine, 'shapes')
    offset.ms = 0
  })
  afterEach(async () => {
    await db?.close()
  })

  const start = (plan: string, manifest: Row = {}): void => {
    id = planOf(engine, 'sql', plan)
    compiled = compile(db, id, {
      manifest: { backfill: { batch: 50, sleepMs: 0 } as never, ...manifest },
    })
    runtime = makeRuntime(db, compiled.manifest, offset)
  }

  /** A write of the app: the statement, then the dual write of the key, in one transaction. */
  const write = (sql: string, key: unknown): Promise<void> =>
    db.executor.transaction(async tx => {
      await tx.query(sql)
      await runtime.dualWrite(tx, id, key)
    })
  /** A delete of the app, with the dual write of the delete. */
  const remove = (sql: string, key: unknown): Promise<void> =>
    db.executor.transaction(async tx => {
      await tx.query(sql)
      await runtime.dualDelete(tx, id, key)
    })
  const insert = async (table: string, column: string, value: string): Promise<number> => {
    await db.executor.query(`INSERT INTO ${table} (${column}) VALUES ('${value}')`)
    return Number((await db.sql(`SELECT max(id) AS id FROM ${table}`))[0]!.id)
  }

  /** From cut_over to closed: the reverse checks, the cleanup and the contract migration. */
  const finish = async (): Promise<void> => {
    const control = runtime.control(id)
    const reverse = await runtime.verifier(id).run('reverse')
    expect(reverse.map(check => check.mismatches)).toEqual([0])
    expect(await control.autoAdvance()).toMatchObject({ phase: 'soaking' })
    offset.ms = 25 * 3_600_000
    await runtime.verifier(id).run('reverse')
    const attest = { referenceCount: 0 }
    await refused('gate_failed', () => control.advance({ actor: ana, approval: 'ben', attest }), [
      'cleanup_deployed',
    ])
    runtime.declareCleanup(id)
    await control.advance({ actor: ana, approval: 'ben', attest })
    expect(await runtime.tick()).toEqual([
      { id, phase: 'cleanup_merged', status: 'active', advanced: false },
    ])
    const post = await runSqlMigrations(db.executor, db.dir, { phase: 'post' })
    expect(post.ran.map(file => file.version)).toEqual([compiled.contract])
    expect(await runtime.tick()).toEqual([
      { id, phase: 'contracted', status: 'active', advanced: true },
    ])
    await control.advance({
      actor: AUTOMATION,
      attest: { flagArchived: true, scaffoldingRemoved: true },
    })
    expect(await phaseOf(runtime, id)).toEqual(['closed', 'active'])
    expect(await runtime.ledger.eventsValid(id)).toBe(true)
  }

  describe('move_field: users.email goes to profiles.email', () => {
    beforeEach(async () => {
      if (skip) return
      const serial =
        engine === 'sqlite' ? 'integer PRIMARY KEY AUTOINCREMENT' : 'serial PRIMARY KEY'
      await db.executor.query(
        `CREATE TABLE profiles (id ${engine === 'mysql' ? 'int NOT NULL AUTO_INCREMENT PRIMARY KEY' : serial}, user_id bigint NOT NULL UNIQUE)`,
      )
    })

    const emails = async (): Promise<unknown[][]> =>
      (
        await db.sql(
          'SELECT u.id AS id, u.email AS old, p.email AS fresh FROM users u LEFT JOIN profiles p ON p.user_id = u.id ORDER BY u.id',
        )
      ).map(row => [Number(row.id), row.old, row.fresh])
    const profile = async (user: number): Promise<unknown> =>
      (await db.sql(`SELECT email FROM profiles WHERE user_id = ${user}`))[0]?.email

    it('goes from planned to closed', async () => {
      start('move_email')
      const old = await insert('users', 'email', ' Old@Example.com ')
      await db.executor.query(`INSERT INTO profiles (user_id) VALUES (${old})`)
      const alone = await insert('users', 'email', 'No@Profile.io')
      await toDualWriting(db, runtime, id)

      // The old table has the authority: a write to it goes to the profile.
      const ada = await insert('users', 'email', ' Ada@Example.com')
      // A new target row gets the value of its source row.
      await write(`INSERT INTO profiles (user_id) VALUES (${ada})`, ada)
      expect(await profile(ada)).toBe('ada@example.com')
      await write(`UPDATE users SET email = 'Ada@King.io' WHERE id = ${ada}`, ada)
      expect(await profile(ada)).toBe('ada@king.io')
      await write(`UPDATE users SET email = 'Cols@King.io' WHERE id IN (${ada}, ${alone})`, [
        ada,
        alone,
      ])
      expect(await profile(ada)).toBe('cols@king.io')
      expect(await profile(old)).toBeNull()
      // A move_field plan has no row to remove.
      expect(await runtime.dualDelete(db.executor, id, ada)).toBeNull()

      await toCutOver(runtime, id)
      expect(await emails()).toEqual([
        [old, ' Old@Example.com ', 'old@example.com'],
        [alone, 'Cols@King.io', null],
        [ada, 'Cols@King.io', 'cols@king.io'],
      ])
      const job = await runtime.ledger.job(id, 'backfill')
      expect(job).toMatchObject({ status: 'succeeded', rows_total: 3 })

      // The new table has the authority: a write to the profile goes to the user.
      await write(`UPDATE profiles SET email = 'new@side.io' WHERE user_id = ${ada}`, ada)
      expect((await emails())[2]).toEqual([ada, 'new@side.io', 'new@side.io'])
      await write(`UPDATE profiles SET email = 'bulk@side.io' WHERE user_id = ${old}`, [old])
      expect((await emails())[0]).toEqual([old, 'bulk@side.io', 'bulk@side.io'])

      await finish()
      expect(await db.columnExists('users', 'email')).toBe(false)
    })

    it('runs a hook transform, and the diff finds a row that is not equal', async () => {
      start('move_email', { forwardHook: 'CleanEmail' })
      runtime.hook('CleanEmail', row => ({
        email: row.email == null ? null : String(row.email).trim().toLowerCase(),
      }))
      const control = runtime.control(id)
      const ada = await insert('users', 'email', ' Ada@Example.com')
      await db.executor.query(`INSERT INTO profiles (user_id) VALUES (${ada})`)
      await toDualWriting(db, runtime, id)
      await write(`UPDATE users SET email = 'Ada@Hook.io ' WHERE id = ${ada}`, ada)
      expect(await profile(ada)).toBe('ada@hook.io')
      const ben = await insert('users', 'email', 'BEN@Example.com')
      await db.executor.query(`INSERT INTO profiles (user_id) VALUES (${ben})`)
      await control.advance({ actor: ana })
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
      expect(await profile(ben)).toBe('ben@example.com')
      await control.advance({ actor: ana })
      await db.executor.query(`UPDATE profiles SET email = 'wrong@x.y' WHERE user_id = ${ben}`)
      const diff = (await runtime.verifier(id).run()).find(check => check.kind === 'full_diff')!
      expect(diff.mismatches).toBe(1)
      expect(diff.sampleKeys.map(Number)).toEqual([ben])
    })
  })

  describe('table_rewrite: customers becomes clients', () => {
    const client = async (key: number): Promise<Row | undefined> =>
      (await db.sql(`SELECT * FROM clients WHERE id = ${key}`))[0]
    const count = async (table: string): Promise<number> =>
      Number((await db.sql(`SELECT count(*) AS n FROM ${table}`))[0]!.n)

    it('goes from planned to closed', async () => {
      start('rewrite_customers')
      for (let n = 1; n <= 120; n++) {
        await db.executor.query(`INSERT INTO customers (name) VALUES (' Name ${n} ')`)
      }
      await toDualWriting(db, runtime, id)
      expect(await count('clients')).toBe(0)

      // Each write to the old table goes to the new table, with the same key.
      const ada = await insert('customers', 'name', ' Ada Lovelace ')
      await runtime.dualWrite(db.executor, id, ada)
      expect(await client(ada)).toMatchObject({
        display_name: 'Ada Lovelace',
        name_key: 'ada lovelace',
      })
      await write(`UPDATE customers SET name = 'Ada King' WHERE id = ${ada}`, ada)
      expect((await client(ada))!.name_key).toBe('ada king')

      // A delete goes to the new table too, and a deleted row does not come back.
      const gone = await insert('customers', 'name', 'Gone Soon')
      const bulk = await insert('customers', 'name', 'Gone In Bulk')
      await runtime.dualWrite(db.executor, id, [gone, bulk])
      expect(await count('clients')).toBe(3)
      await remove(`DELETE FROM customers WHERE id = ${gone}`, gone)
      await remove(`DELETE FROM customers WHERE id = ${bulk}`, [bulk])
      expect(await count('clients')).toBe(1)
      expect(await runtime.ledger.tombstones(id)).toEqual([String(gone), String(bulk)])

      await toCutOver(runtime, id)
      expect(await count('clients')).toBe(121)
      expect(await client(1)).toMatchObject({ display_name: 'Name 1', name_key: 'name 1' })

      // A target row with no source row is a mismatch.
      await db.executor.query("INSERT INTO clients (id, display_name) VALUES (9999, 'Orphan')")
      const diff = (await runtime.verifier(id).run()).find(check => check.kind === 'full_diff')!
      expect(diff.mismatches).toBe(1)
      expect(diff.sampleKeys.map(Number)).toEqual([9999])
      await db.executor.query('DELETE FROM clients WHERE id = 9999')

      // The new table has the authority.
      await write(`UPDATE clients SET display_name = 'Ada Again' WHERE id = ${ada}`, ada)
      expect((await db.sql(`SELECT name FROM customers WHERE id = ${ada}`))[0]!.name).toBe(
        'Ada Again',
      )
      await remove('DELETE FROM clients WHERE id = 2', 2)
      expect(await count('customers')).toBe(120)
      expect(await runtime.ledger.tombstones(id)).toHaveLength(3)

      // The contract migration drops the old table.
      await finish()
      expect(await runtime.db.tableExists('customers')).toBe(false)
      expect(await count('clients')).toBe(120)
    })

    it('writes the result of a hook to a new target row', async () => {
      start('rewrite_customers', { forwardHook: 'Clients' })
      runtime.hook('Clients', row => {
        const name = String(row.name).trim()
        return { display_name: name, name_key: name.toLowerCase() }
      })
      const ada = await insert('customers', 'name', ' Ada Lovelace ')
      await toDualWriting(db, runtime, id)
      const eve = await insert('customers', 'name', ' Eve ')
      await runtime.dualWrite(db.executor, id, eve)
      expect(await client(eve)).toMatchObject({ display_name: 'Eve', name_key: 'eve' })
      await runtime.control(id).advance({ actor: ana })
      expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
      expect(await client(ada)).toMatchObject({ display_name: 'Ada Lovelace' })
      await runtime.control(id).advance({ actor: ana })
      const checks = await runtime.verifier(id).run()
      expect(checks.map(check => check.mismatches)).toEqual([0, 0])
    })
  })
})
