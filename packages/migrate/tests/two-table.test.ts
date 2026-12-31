import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { STATEMENT_BREAK, compilePlan } from '../src/compiler/index.js'
import type { Manifest } from '../src/compiler/index.js'

const compileDir = join(
  fileURLToPath(new URL('../../../spec', import.meta.url)),
  'vectors/migrate/compile',
)
const NOW = new Date('2026-12-12T07:00:00Z')

type Row = Record<string, unknown>

/** A SQLite database with the expand migration of a plan, and a runner of its statements. */
function setup(name: string, before: string[]) {
  const result = compilePlan(readFileSync(join(compileDir, name, 'plan.yaml'), 'utf8'), {
    now: NOW,
    contract: true,
  })
  if (!result.ok) throw new Error(JSON.stringify(result.problems))
  const db = new DatabaseSync(':memory:')
  for (const sql of before) db.exec(sql)
  const file = (part: string): string =>
    result.files.find(candidate => candidate.path.endsWith(`${part}.sql`))!.content
  const migrate = (part: string): void => {
    for (const sql of file(part).split(STATEMENT_BREAK)) db.exec(sql)
  }
  migrate('expand')
  const manifest: Manifest = result.manifest
  const run = (statement: string, binds: Record<string, unknown> = {}): Row[] => {
    const { sql, binds: names } = manifest.statements[statement]!
    const values = names.map(bind => binds[bind] as string | number | null)
    const prepared = db.prepare(sql)
    if (/^\s*SELECT/i.test(sql)) return prepared.all(...values) as Row[]
    prepared.run(...values)
    return []
  }
  const all = (sql: string): Row[] => db.prepare(sql).all() as Row[]
  return { db, manifest, run, all, migrate }
}

describe('a move_field plan on SQLite', () => {
  const app = () => {
    const made = setup('sql_sqlite_move_email', [
      'CREATE TABLE users (id integer PRIMARY KEY, email varchar(255))',
      'CREATE TABLE profiles (id integer PRIMARY KEY, user_id integer NOT NULL UNIQUE)',
      "INSERT INTO users (id, email) VALUES (1, ' A@b.c '), (2, 'd@e.f'), (3, 'NO@profile.x')",
      'INSERT INTO profiles (id, user_id) VALUES (10, 1), (20, 2)',
    ])
    return made
  }

  it('has the link column and an alias for each target column', () => {
    const { manifest } = app()
    expect(manifest.target).toMatchObject({
      table: 'profiles',
      link: 'user_id',
      aliases: { email: 'bdm_new_email' },
    })
  })

  it('backfills the target rows from the source rows, and the diff is then zero', () => {
    const { run, all } = app()
    const hi = run('rangeEndFirst', { limit: 500 })[0]!.hi
    expect(hi).toBe(3)
    // A user with no profile is not a part of the migration.
    expect(run('diffForwardFirst', { hi })[0]!.n).toBe(2)
    expect(run('diffForwardKeysFirst', { hi }).map(row => row.k)).toEqual([1, 2])
    run('backfillForwardFirst', { hi })
    expect(all('SELECT user_id, email FROM profiles ORDER BY id')).toEqual([
      { user_id: 1, email: 'a@b.c' },
      { user_id: 2, email: 'd@e.f' },
    ])
    expect(run('diffForwardFirst', { hi })[0]!.n).toBe(0)
    expect(run('diffForward', { lo: 1, hi })[0]!.n).toBe(0)
  })

  it('syncs one row in each direction', () => {
    const { run, all, db } = app()
    run('syncForward', { key: 2 })
    expect(all('SELECT email FROM profiles ORDER BY id')).toEqual([
      { email: null },
      { email: 'd@e.f' },
    ])
    db.exec("UPDATE profiles SET email = 'new@e.f' WHERE user_id = 2")
    // The profile of user 1 has no email yet, so that row differs too.
    expect(run('diffReverseFirst', { hi: 3 })[0]!.n).toBe(2)
    expect(run('diffReverseRowsFirst', { hi: 3 })[1]).toEqual({
      id: 2,
      email: 'd@e.f',
      bdm_new_email: 'new@e.f',
    })
    run('syncReverse', { key: 2 })
    expect(all('SELECT email FROM users WHERE id = 2')).toEqual([{ email: 'new@e.f' }])
    run('backfillReverseFirst', { hi: 3 })
    run('backfillReverse', { lo: 0, hi: 3 })
    expect(run('diffReverse', { lo: 0, hi: 3 })[0]!.n).toBe(0)
    expect(all('SELECT email FROM users ORDER BY id')).toEqual([
      { email: null },
      { email: 'new@e.f' },
      { email: 'NO@profile.x' },
    ])
  })

  it('gives a row with the two sides, and writes the values of a hook', () => {
    const { run, all } = app()
    expect(run('selectKey', { key: 3 })).toEqual([
      { id: 3, email: 'NO@profile.x', bdm_new_email: null },
    ])
    expect(run('selectRange', { lo: 1, hi: 3 })).toHaveLength(2)
    expect(run('lockRangeFirst', { hi: 1 })).toHaveLength(1)
    expect(run('lockKey', { key: 1 })).toHaveLength(1)
    run('writeTarget', { key: 1, email: 'hook@b.c' })
    run('writeSource', { key: 2, email: 'hook@e.f' })
    expect(all('SELECT email FROM profiles WHERE user_id = 1')).toEqual([{ email: 'hook@b.c' }])
    expect(all('SELECT email FROM users WHERE id = 2')).toEqual([{ email: 'hook@e.f' }])
  })

  it('checks the invariants on the new side', () => {
    const { run, db } = app()
    run('backfillForwardFirst', { hi: 3 })
    expect(run('invariant1')[0]!.n).toBe(0)
    db.exec("UPDATE profiles SET email = 'UP@b.c' WHERE user_id = 1")
    expect(run('invariant1')[0]!.n).toBe(1)
    expect(run('invariant1Keys').map(row => row.k)).toEqual([1])
  })

  it('removes the old column in the contract migration, after the ledger guard', () => {
    const { migrate, all, db, manifest } = app()
    // The ledger has no row for the plan: the guard stops the migration.
    db.exec(
      'CREATE TABLE benchdog_migrations (id varchar(255), phase varchar(255), status varchar(255), plan_hash varchar(64))',
    )
    expect(() => migrate('contract')).toThrow(/NOT NULL constraint failed/)
    expect(all('SELECT email FROM users WHERE id = 2')).toEqual([{ email: 'd@e.f' }])

    db.prepare("INSERT INTO benchdog_migrations VALUES (?, 'cleanup_merged', 'active', ?)").run(
      manifest.id,
      manifest.planHash,
    )
    migrate('contract')
    expect(all('SELECT * FROM users ORDER BY id')).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
  })
})

describe('a table_rewrite plan on SQLite', () => {
  const app = () =>
    setup('sql_sqlite_rewrite_customers', [
      'CREATE TABLE customers (id integer PRIMARY KEY, name varchar(255))',
      "INSERT INTO customers (id, name) VALUES (1, ' Ana Diaz '), (2, 'BEN'), (3, NULL)",
    ])

  it('makes the new table with the key of the old table', () => {
    const { manifest, all } = app()
    expect(manifest.target).toMatchObject({ table: 'clients', link: 'id' })
    expect(all('SELECT * FROM clients')).toEqual([])
  })

  it('backfills each row one time, and a second run changes nothing', () => {
    const { run, all } = app()
    expect(run('diffForwardFirst', { hi: 3 })[0]!.n).toBe(3)
    run('backfillForwardFirst', { hi: 2 })
    run('backfillForward', { lo: 2, hi: 3 })
    run('backfillForwardFirst', { hi: 3 })
    expect(all('SELECT * FROM clients ORDER BY id')).toEqual([
      { id: 1, display_name: 'Ana Diaz', name_key: 'ana diaz' },
      { id: 2, display_name: 'BEN', name_key: 'ben' },
      { id: 3, display_name: null, name_key: null },
    ])
    expect(run('diffForwardFirst', { hi: 3 })[0]!.n).toBe(0)
    expect(run('selectKey', { key: 1 })).toEqual([
      { id: 1, name: ' Ana Diaz ', bdm_new_display_name: 'Ana Diaz', bdm_new_name_key: 'ana diaz' },
    ])
  })

  it('syncs a new row and a changed row to the new table', () => {
    const { run, all, db } = app()
    run('syncForward', { key: 2 })
    db.exec("UPDATE customers SET name = 'Ben Ito' WHERE id = 2")
    expect(run('diffForwardKeysFirst', { hi: 2 }).map(row => row.k)).toEqual([1, 2])
    run('syncForward', { key: 2 })
    expect(all('SELECT * FROM clients')).toEqual([
      { id: 2, display_name: 'Ben Ito', name_key: 'ben ito' },
    ])
  })

  it('does not write a target row for a source row that is not there', () => {
    const { run, all } = app()
    run('writeTarget', { key: 99, display_name: 'Ghost', name_key: 'ghost' })
    run('writeTarget', { key: 1, display_name: 'Ana', name_key: 'ana' })
    run('writeTarget', { key: 1, display_name: 'Ana D', name_key: 'ana d' })
    expect(all('SELECT * FROM clients')).toEqual([
      { id: 1, display_name: 'Ana D', name_key: 'ana d' },
    ])
  })

  it('writes the old side from the new side after the cut over', () => {
    const { run, all, db } = app()
    run('backfillForwardFirst', { hi: 3 })
    db.exec("UPDATE clients SET display_name = 'Ana Ruiz' WHERE id = 1")
    expect(run('diffReverseKeysFirst', { hi: 3 }).map(row => row.k)).toEqual([1])
    run('syncReverse', { key: 1 })
    expect(all('SELECT name FROM customers WHERE id = 1')).toEqual([{ name: 'Ana Ruiz' }])
  })

  it('finds and removes the target rows with no source row', () => {
    const { run, all, db } = app()
    run('backfillForwardFirst', { hi: 3 })
    expect(run('orphans')[0]!.n).toBe(0)
    db.exec('DELETE FROM customers WHERE id = 2')
    expect(run('orphans')[0]!.n).toBe(1)
    expect(run('orphanKeys').map(row => row.k)).toEqual([2])
    run('deleteOrphans')
    run('deleteTarget', { key: 3 })
    run('deleteSource', { key: 3 })
    expect(all('SELECT id FROM clients')).toEqual([{ id: 1 }])
    expect(all('SELECT id FROM customers')).toEqual([{ id: 1 }])
  })
})

describe('the limits of a plan with two tables', () => {
  const plan = (name: string): string => readFileSync(join(compileDir, name, 'plan.yaml'), 'utf8')

  it('refuses sync triggers', () => {
    const text = plan('sql_move_email').replace('backfill:', 'sync: { mode: trigger }\nbackfill:')
    const result = compilePlan(text, { now: NOW })
    expect(result).toMatchObject({ ok: false, problems: [{ code: 'unsupported' }] })
  })

  it('refuses Django', () => {
    const text = plan('sql_move_email').replace('migrator: sql', 'migrator: django')
    expect(compilePlan(text, { now: NOW })).toMatchObject({
      ok: false,
      problems: [{ code: 'unsupported' }],
    })
  })

  it('refuses an invariant that reads the old side', () => {
    const text = plan('sql_rewrite_customers').replace("display_name <> ''", "name <> ''")
    expect(compilePlan(text, { now: NOW })).toMatchObject({
      ok: false,
      problems: [{ code: 'expr_column' }],
    })
  })
})
