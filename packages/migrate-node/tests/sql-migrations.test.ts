import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  MigrateError,
  isPostDeploy,
  runSqlMigrations,
  splitStatements,
  sqlMigrationFiles,
} from '../src/index.js'
import { ENGINES, VECTORS, openDb } from './support.js'
import type { TestDb } from './support.js'

describe.each(ENGINES)('the SQL migration runner on $engine', ({ engine, skip }) => {
  let db: TestDb
  let lines: string[]
  const log = (line: string): void => void lines.push(line)

  const file = (name: string, body: string): void => writeFileSync(join(db.dir, name), body)
  const columns = async (): Promise<Record<string, boolean>> => ({
    locale: await db.columnExists('customers', 'locale'),
    notes: await db.columnExists('customers', 'notes'),
    name: await db.columnExists('customers', 'name'),
  })

  beforeEach(async context => {
    if (skip) return context.skip()
    db = await openDb(engine, 'sqlrunner')
    lines = []
    file('1_add_locale.sql', 'ALTER TABLE customers ADD COLUMN locale varchar(10) NULL;\n')
    file(
      '2_drop_name.sql',
      '-- The old column goes.\n-- benchdog:phase post\n\nALTER TABLE customers DROP COLUMN name;\n',
    )
    file(
      '10_add_notes.sql',
      "-- Two statements.\nALTER TABLE customers ADD COLUMN notes text NULL;\n--> statement-breakpoint\nUPDATE customers SET notes = 'a;b' WHERE id < 0;\n",
    )
    file('README.md', 'Not a migration.')
  })
  afterEach(async () => {
    await db?.close()
  })

  it('runs only the pre-deploy migrations in the pre phase, in the order of the versions', async () => {
    const result = await runSqlMigrations(db.executor, db.dir, { phase: 'pre', log })
    expect(lines).toEqual([
      'ran 1 add_locale',
      'skipped (post-deploy) 2 drop_name',
      'ran 10 add_notes',
    ])
    expect(result.ran.map(item => item.name)).toEqual(['add_locale', 'add_notes'])
    expect(result.skipped.map(item => item.name)).toEqual(['drop_name'])
    expect(await columns()).toEqual({ locale: true, notes: true, name: true })
    lines = []
    await runSqlMigrations(db.executor, db.dir, { phase: 'pre', log })
    expect(lines).toEqual(['skipped (post-deploy) 2 drop_name'])
  })

  it('runs each pending migration in the post phase', async () => {
    await runSqlMigrations(db.executor, db.dir, { phase: 'pre', log })
    await runSqlMigrations(db.executor, db.dir, { phase: 'post', log })
    expect(lines.at(-1)).toBe('ran 2 drop_name')
    expect(await columns()).toEqual({ locale: true, notes: true, name: false })
    const done = await db.sql('SELECT version, name FROM benchdog_sql_migrations ORDER BY name')
    expect(done.map(row => row.version)).toEqual(['1', '10', '19700101000000', '2'])
    lines = []
    expect(await runSqlMigrations(db.executor, db.dir, { phase: 'post', log })).toEqual({
      ran: [],
      skipped: [],
    })
  })

  it('stops at a migration that fails, and does not record it', async () => {
    file(
      '3_bad.sql',
      'ALTER TABLE customers ADD COLUMN extra text NULL;\n--> statement-breakpoint\nALTER TABLE no_table ADD COLUMN x text;\n',
    )
    await expect(runSqlMigrations(db.executor, db.dir, { phase: 'post', log })).rejects.toThrow(
      /The migration 3_bad failed/,
    )
    expect(lines).toEqual(['ran 1 add_locale', 'ran 2 drop_name'])
    const done = await db.sql('SELECT version FROM benchdog_sql_migrations')
    expect(done.map(row => row.version)).not.toContain('3')
    // The engines of the tests have transactional DDL: the first statement did not stay.
    if (engine !== 'mysql') expect(await db.columnExists('customers', 'extra')).toBe(false)
  })

  it('runs a file with no transaction when its comments ask for it', async () => {
    // A directory and a table of its own: the versions of the two directories do not mix.
    const dir = join(db.dir, 'more')
    mkdirSync(dir)
    writeFileSync(
      join(dir, '3_free.sql'),
      '-- benchdog:no-transaction\nALTER TABLE customers ADD COLUMN extra text NULL;\n',
    )
    await runSqlMigrations(db.executor, dir, { phase: 'pre', table: 'other_versions' })
    expect(await db.columnExists('customers', 'extra')).toBe(true)
    expect(await db.sql("SELECT name FROM other_versions WHERE version = '3'")).toEqual([
      { name: 'free' },
    ])
  })

  it('runs two files that have one version', async () => {
    file('10_add_extra.sql', 'ALTER TABLE customers ADD COLUMN extra text NULL;\n')
    await runSqlMigrations(db.executor, db.dir, { phase: 'pre', log })
    expect(lines).toEqual([
      'ran 1 add_locale',
      'skipped (post-deploy) 2 drop_name',
      'ran 10 add_extra',
      'ran 10 add_notes',
    ])
    expect((await runSqlMigrations(db.executor, db.dir, { phase: 'pre' })).ran).toEqual([])
  })

  it('refuses a phase or a table name that it does not know', async () => {
    await expect(runSqlMigrations(db.executor, db.dir, { phase: 'now' as 'pre' })).rejects.toThrow(
      'The phase is pre or post.',
    )
    await expect(
      runSqlMigrations(db.executor, db.dir, { phase: 'pre', table: 'a b' }),
    ).rejects.toThrow(MigrateError)
    await expect(
      runSqlMigrations(db.executor, join(db.dir, 'none'), { phase: 'pre' }),
    ).rejects.toThrow(/is not there/)
  })
})

describe('the files of the SQL migration runner', () => {
  const golden = join(VECTORS, 'sql_normalize_email/expected/db/migrations')

  it('reads the header of a contract migration that the compiler wrote', () => {
    const files = sqlMigrationFiles(golden)
    expect(files.map(item => [item.name, item.post])).toEqual([
      ['benchdog_sql_normalize_email_expand', false],
      ['benchdog_sql_normalize_email_contract', true],
    ])
  })

  it('reads the mark only in the leading comments', () => {
    expect(isPostDeploy('\n-- benchdog:phase post\nSELECT 1;')).toBe(true)
    expect(isPostDeploy('-- a (post-deploy) migration\nSELECT 1;')).toBe(true)
    expect(isPostDeploy('SELECT 1;\n-- benchdog:phase post\n')).toBe(false)
    expect(isPostDeploy('-- benchdog:phase postpone\nSELECT 1;')).toBe(false)
  })

  it('splits a file at the statement mark, and drops a part with no statement', () => {
    const text = readFileSync(
      join(golden, '20261212070001_benchdog_sql_normalize_email_contract.sql'),
      'utf8',
    )
    const statements = splitStatements(text)
    expect(statements).toHaveLength(8)
    expect(statements[0]).toMatch(/^-- Benchdog Migrate[\s\S]*END \$bdm\$;$/)
    expect(statements.at(-1)).toBe('ALTER TABLE "users" DROP COLUMN "email";')
    expect(splitStatements('-- only a comment\n--> statement-breakpoint\n\n')).toEqual([])
  })
})
