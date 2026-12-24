import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  ToolError,
  checkShadowUrl,
  compileTool,
  configFromEnv,
  databaseKey,
  explainTool,
  fixtureValue,
  inspectSchemaTool,
  lintTool,
  openConn,
  proposePlanTool,
  shadowApplyTool,
  statisticsTool,
} from '../src/index.js'
import type { ShadowResult } from '../src/index.js'
import { SQLITE_SETUP, expectNoSecret, sqliteMain, tempDir, vector } from './support.js'

const main = sqliteMain()
const config = { databaseUrl: main.url }

const SQLITE_PLAN = vector('sql_sqlite_normalize_email/plan.yaml')

/** The steps of a run as `name: status`. */
const stepsOf = (result: ShadowResult): string[] => {
  if (!('steps' in result)) throw new Error(JSON.stringify(result))
  return result.steps.map(step => `${step.name}: ${step.status}`)
}

const ALL_PASS = [
  'setup: pass',
  'fixtures: pass',
  'up: pass',
  'backfill: pass',
  'forward_diff: pass',
  'invariants: pass',
  'backfill_again: pass',
  'down: pass',
  'up_again: pass',
  'cleanup: pass',
]

describe('configFromEnv', () => {
  it('reads the two URLs', () => {
    expect(configFromEnv({})).toEqual({})
    expect(
      configFromEnv({
        BENCHDOG_MIGRATE_DATABASE_URL: 'sqlite:a.db',
        BENCHDOG_MIGRATE_SHADOW_URL: 'sqlite::memory:',
      }),
    ).toEqual({ databaseUrl: 'sqlite:a.db', shadowUrl: 'sqlite::memory:' })
  })
})

describe('inspect_schema on SQLite', () => {
  it('gives the columns, the keys, the indexes and the triggers', async () => {
    const schema = await inspectSchemaTool(config, {})
    expect(schema.dialect).toBe('sqlite')
    expect(schema.tables.map(table => table.name)).toEqual([
      'customers',
      'profiles',
      'teams',
      'users',
    ])
    const users = schema.tables.find(table => table.name === 'users')!
    expect(
      users.columns.map(column => [column.name, column.type, column.nullable, column.default]),
    ).toEqual([
      ['id', 'INTEGER', true, null],
      ['email', 'varchar(320)', false, null],
      ['name', 'TEXT', true, null],
      ['team_id', 'INTEGER', true, null],
      ['score', 'decimal(10, 2)', true, '0'],
      ['created_at', 'datetime(6)', true, null],
    ])
    expect(users.primaryKey).toEqual(['id'])
    expect(users.indexes).toEqual([
      { name: 'idx_users_email', unique: true, primary: false, columns: ['email'] },
      { name: 'idx_users_team', unique: false, primary: false, columns: ['team_id'] },
    ])
    expect(users.foreignKeys).toEqual([
      { name: 'fk_0', columns: ['team_id'], referencedTable: 'teams', referencedColumns: ['id'] },
    ])
    expect(users.triggers.map(trigger => trigger.name)).toEqual(['users_touch'])
    expectNoSecret(schema)
  })

  it('gives only the tables of the argument', async () => {
    const schema = await inspectSchemaTool(config, { tables: ['teams', 'nothing'] })
    expect(schema.tables.map(table => table.name)).toEqual(['teams'])
  })

  it('needs the database URL', async () => {
    await expect(inspectSchemaTool({}, {})).rejects.toMatchObject({ code: 'no_database' })
  })

  it('opens the database as read-only', async () => {
    const conn = await openConn(main.url, { readOnly: true })
    await expect(conn.query('CREATE TABLE nope (id integer)')).rejects.toThrow(/readonly/i)
    await expect(conn.query("INSERT INTO teams (id, name) VALUES (9, 'x')")).rejects.toThrow(
      /readonly/i,
    )
    await conn.close()
  })
})

describe('statistics on SQLite', () => {
  it('gives the estimates of the planner and no value of a row', async () => {
    const stats = await statisticsTool(config, { table: 'users' })
    expect(stats).toMatchObject({ dialect: 'sqlite', table: 'users', rowEstimate: 41 })
    expect(stats.columns.map(column => column.name)).toEqual([
      'id',
      'email',
      'name',
      'team_id',
      'score',
      'created_at',
    ])
    expect(stats.columns.find(column => column.name === 'email')).toMatchObject({
      distinctEstimate: 41,
      nullFraction: null,
    })
    expect(stats.columns.find(column => column.name === 'team_id')).toMatchObject({
      distinctEstimate: 1,
    })
    expectNoSecret(stats)
    // Each value of the result is a number, null, a column name or a note of the server.
    const strings = JSON.stringify(stats).match(/"[^"]*"/g) ?? []
    expect(strings.some(item => /@|secret|Private/i.test(item))).toBe(false)
  })

  it('refuses a table that is not there', async () => {
    await expect(statisticsTool(config, { table: 'nothing' })).rejects.toMatchObject({
      code: 'table_missing',
    })
  })
})

describe('lint', () => {
  it('gives the findings of migrate lint for a Rails app', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'Gemfile'), 'gem "rails"\n')
    mkdirSync(join(dir, 'db/migrate'), { recursive: true })
    writeFileSync(
      join(dir, 'db/migrate/20260101000000_add_locale.rb'),
      'class AddLocale < ActiveRecord::Migration[7.1]\n  def change\n    add_column :users, :locale, :string\n  end\nend\n',
    )
    writeFileSync(
      join(dir, 'db/migrate/20260102000000_fill.rb'),
      'class Fill < ActiveRecord::Migration[7.1]\n  def up\n    User.update_all(locale: "en")\n    remove_column :users, :old\n  end\nend\n',
    )
    const result = await lintTool({ dir })
    expect(result.ok).toBe(false)
    expect(result.findings.map(item => [item.file, item.code])).toEqual([
      ['db/migrate/20260102000000_fill.rb', 'mixed_ddl_data'],
      ['db/migrate/20260102000000_fill.rb', 'destructive_pre_deploy'],
    ])
    expect(result.warnings).toMatchObject([{ level: 'warning', code: 'linter_missing' }])
    expect(result.summary).toBe('2 migrations, 2 errors, 1 warnings, 0 allowed.')
  })

  it('lints only the migrations that are new after the base', async () => {
    const dir = tempDir()
    const git = (...args: string[]): void => {
      execFileSync(
        'git',
        [
          '-c',
          'user.email=t@example.com',
          '-c',
          'user.name=t',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        { cwd: dir },
      )
    }
    writeFileSync(join(dir, 'Gemfile'), 'gem "rails"\n')
    mkdirSync(join(dir, 'db/migrate'), { recursive: true })
    writeFileSync(join(dir, 'db/migrate/20260101000000_old.rb'), 'User.update_all(a: 1)\n')
    git('init', '-q')
    git('add', '.')
    git('commit', '-q', '-m', 'base')
    git('tag', 'base')
    writeFileSync(join(dir, 'db/migrate/20260102000000_new.rb'), 'add_column :users, :a, :string\n')
    git('add', '.')
    git('commit', '-q', '-m', 'next')
    const result = await lintTool({ dir, base: 'base' })
    expect(result.findings).toEqual([])
    expect(result.summary).toMatch(/^1 migrations, 0 errors/)
  })

  it('refuses a directory that is not a Rails or a Django app', async () => {
    await expect(lintTool({ dir: tempDir() })).rejects.toMatchObject({ code: 'lint_failed' })
  })
})

describe('explain', () => {
  it('explains SQL text', async () => {
    const result = await explainTool(
      {},
      { sql: 'ALTER TABLE users DROP COLUMN email; CREATE INDEX i ON users (name)' },
    )
    if (!result.ok || result.from !== 'sql') throw new Error('The result must be for SQL.')
    expect(result.explanation.dialect).toBe('postgres')
    expect(
      result.explanation.statements.map(record => [
        record.kind,
        record.locks.level,
        record.locks.source,
      ]),
    ).toEqual([
      ['drop_column', 'ACCESS EXCLUSIVE', 'rule'],
      ['create_index', 'SHARE', 'rule'],
    ])
  })

  it('uses the dialect of the database of the app', async () => {
    const result = await explainTool(config, { sql: 'ALTER TABLE users DROP COLUMN email' })
    if (!result.ok || result.from !== 'sql') throw new Error('The result must be for SQL.')
    expect(result.explanation.statements[0]).toMatchObject({
      locks: { level: 'DATABASE WRITE LOCK' },
      rewrite: { value: true },
    })
  })

  it('explains a migration file', async () => {
    const dir = tempDir()
    const file = join(dir, 'contract.rb')
    writeFileSync(
      file,
      vector(
        'normalize_email/expected/db/migrate/20261212070001_benchdog_normalize_email_contract.rb',
      ),
    )
    const result = await explainTool({}, { file, dialect: 'postgres' })
    if (!result.ok || result.from !== 'file') throw new Error('The result must be for a file.')
    expect(result.explanation.format).toBe('rails')
    expect(result.explanation.statements.map(record => record.kind)).toContain('drop_column')
  })

  it('explains the expand and the contract statements of a plan', async () => {
    // The plan is for Rails. The records are for its SQL statements.
    const result = await explainTool({}, { plan: vector('trigger_normalize_email/plan.yaml') })
    if (!result.ok || result.from !== 'plan') throw new Error('The result must be for a plan.')
    expect(result.expand.statements.map(record => record.kind)).toEqual([
      'add_column',
      'create_function',
      'create_trigger',
    ])
    expect(result.contract.statements.map(record => record.kind)).toEqual([
      'ledger_guard',
      'drop_trigger',
      'drop_function',
      'add_constraint',
      'validate_constraint',
      'set_not_null',
      'drop_constraint',
      'drop_column',
    ])
    expect(result.contract.statements.at(-1)).toMatchObject({
      dataLoss: { risk: 'high' },
      reversible: { value: false },
    })
  })

  it('gives the problems of a plan that is not valid', async () => {
    const result = await explainTool({}, { plan: 'id: x\nspec: 1\n' })
    expect(result).toMatchObject({
      ok: false,
      problems: expect.arrayContaining([expect.objectContaining({ code: 'schema' })]),
    })
  })

  it('needs one input', async () => {
    await expect(explainTool({}, {})).rejects.toBeInstanceOf(ToolError)
    await expect(explainTool({}, { sql: 'SELECT 1', plan: 'x' })).rejects.toMatchObject({
      code: 'bad_arguments',
    })
  })
})

describe('propose_plan', () => {
  it('gives the hash and the files of a valid plan', async () => {
    const result = await proposePlanTool({}, { plan: vector('normalize_email/plan.yaml') })
    if (!result.ok) throw new Error(JSON.stringify(result))
    expect(result.planId).toBe('normalize_email')
    expect(result.planHash).toMatch(/^[0-9a-f]{64}$/)
    expect(result.files.map(file => file.replace(/\d{14}/, 'VERSION'))).toEqual([
      'db/migrate/VERSION_benchdog_normalize_email_expand.rb',
      'benchdog/migrate/normalize_email.lock.json',
      'benchdog/migrate/normalize_email.cleanup.md',
    ])
    expect(result.schemaCheck).toMatch(/^not checked/)
  })

  it('gives the problems of the schema, the plan rules and the expressions', async () => {
    expect(await proposePlanTool({}, { plan: 'id: [' })).toMatchObject({
      ok: false,
      problems: expect.arrayContaining([expect.objectContaining({ code: 'yaml' })]),
    })
    expect(await proposePlanTool({}, { plan: 'id: x\nspec: 1\n' })).toMatchObject({
      ok: false,
      problems: expect.arrayContaining([expect.objectContaining({ code: 'schema' })]),
    })
    const broken = SQLITE_PLAN.replace('lower(trim(email))', 'md5(email)')
    const result = await proposePlanTool({}, { plan: broken })
    expect(result).toMatchObject({
      ok: false,
      problems: expect.arrayContaining([expect.objectContaining({ code: 'expr_function' })]),
    })
  })

  it('checks the plan against the schema of the database', async () => {
    const ok = await proposePlanTool(config, { plan: SQLITE_PLAN })
    expect(ok).toMatchObject({ ok: true, schemaCheck: 'checked' })

    const codes = async (plan: string): Promise<string[]> => {
      const result = await proposePlanTool(config, { plan })
      return result.ok ? [] : result.problems.map(problem => problem.code)
    }
    expect(await codes(SQLITE_PLAN.replaceAll('table: users', 'table: people'))).toEqual([
      'source_table_missing',
    ])
    expect(
      await codes(
        SQLITE_PLAN.replace('columns: [email]', 'columns: [mail]')
          .replace('email: email_normalized', 'mail: email_normalized')
          .replace('lower(trim(email))', 'lower(trim(mail))'),
      ),
    ).toEqual(['source_column_missing'])
    expect(
      await codes(SQLITE_PLAN.replace('columns: [email]', 'columns: [email], key: uid')),
    ).toEqual(['key_missing'])
    expect(
      await codes(SQLITE_PLAN.replace('columns: [email]', 'columns: [email], key: name')),
    ).toEqual(['key_not_unique'])
    expect(
      await codes(
        SQLITE_PLAN.replaceAll('email_normalized', 'name').replace(
          'invariants: ["name = lower(name)"]',
          'invariants: []',
        ),
      ),
    ).toEqual(['target_column_exists'])

    const move = vector('sql_sqlite_move_email/plan.yaml')
    expect(await codes(move)).toEqual([])
    expect(await codes(move.replace('table: profiles', 'table: accounts'))).toEqual([
      'target_table_missing',
    ])
    expect(await codes(move.replace('joinKey: user_id', 'joinKey: owner_id'))).toEqual([
      'join_key_missing',
    ])
    expect(
      await codes(
        move
          .replace('name: email,', 'name: bio,')
          .replace('forward: { columns: { email:', 'forward: { columns: { bio:')
          .replace('reverse: { columns: { email: email }', 'reverse: { columns: { email: bio }')
          .replace('"email = lower(email)"', '"bio = lower(bio)"'),
      ),
    ).toEqual(['target_column_exists'])

    const rewrite = vector('sql_sqlite_rewrite_customers/plan.yaml')
    expect(await codes(rewrite)).toEqual([])
    expect(await codes(rewrite.replace('table: clients', 'table: teams'))).toEqual([
      'target_table_exists',
    ])

    // A plan for PostgreSQL does not go with a SQLite database.
    expect(await codes(vector('sql_normalize_email/plan.yaml'))).toEqual(['store_mismatch'])
  })
})

describe('compile', () => {
  it('writes the files of the plan into the app, as the CLI does', async () => {
    const dir = tempDir()
    const result = await compileTool({ plan: vector('sql_normalize_email/plan.yaml'), dir })
    if (!result.ok) throw new Error(JSON.stringify(result))
    expect(result.files).toHaveLength(3)
    for (const file of result.files) expect(existsSync(join(dir, file))).toBe(true)
    const manifest = JSON.parse(
      readFileSync(join(dir, 'benchdog/migrate/sql_normalize_email.lock.json'), 'utf8'),
    ) as { planHash: string; migrations: { contract: unknown } }
    expect(manifest.planHash).toBe(result.planHash)
    expect(manifest.migrations.contract).toBeNull()
    const proposed = await proposePlanTool({}, { plan: vector('sql_normalize_email/plan.yaml') })
    expect(proposed).toMatchObject({ ok: true, planHash: result.planHash })

    // A second compile with the plan file in the app keeps the version, and adds the contract.
    writeFileSync(join(dir, 'plan.yaml'), vector('sql_normalize_email/plan.yaml'))
    const again = await compileTool({ planFile: 'plan.yaml', dir, contract: true })
    if (!again.ok) throw new Error(JSON.stringify(again))
    expect(again.files[0]).toBe(result.files[0])
    expect(again.files).toHaveLength(4)
    expect(again.files[1]).toMatch(/_contract\.sql$/)
  })

  it('gives the problems of a plan and writes no file', async () => {
    const dir = tempDir()
    const result = await compileTool({ plan: 'id: x\nspec: 1\n', dir })
    expect(result).toMatchObject({
      ok: false,
      problems: expect.arrayContaining([expect.objectContaining({ code: 'schema' })]),
    })
    expect(existsSync(join(dir, 'benchdog'))).toBe(false)
    await expect(compileTool({ dir })).rejects.toMatchObject({ code: 'bad_arguments' })
    await expect(compileTool({ dir, planFile: 'no.yaml' })).rejects.toMatchObject({
      code: 'plan_file_missing',
    })
  })
})

describe('shadow_apply: the shadow URL', () => {
  it('refuses when the shadow URL is not set', async () => {
    await expect(
      shadowApplyTool({ databaseUrl: main.url }, { plan: SQLITE_PLAN }),
    ).rejects.toMatchObject({ code: 'no_shadow' })
  })

  it('refuses when the shadow URL is the database of the app', async () => {
    await expect(
      shadowApplyTool({ databaseUrl: main.url, shadowUrl: main.url }, { plan: SQLITE_PLAN }),
    ).rejects.toMatchObject({ code: 'shadow_is_main' })
    const url = 'postgresql://app:secret@db.example.com:5432/shop'
    expect(() => checkShadowUrl({ databaseUrl: url, shadowUrl: url })).toThrow(ToolError)
    // The same database with a different user, a different option or a different name of the host.
    for (const shadowUrl of [
      'postgres://admin:other@db.example.com/shop',
      'postgresql://app:secret@DB.example.com:5432/shop?options=-c%20search_path%3Dshadow',
    ]) {
      expect(() => checkShadowUrl({ databaseUrl: url, shadowUrl })).toThrow(
        /names the database of the app/,
      )
    }
    expect(() =>
      checkShadowUrl({
        databaseUrl: 'postgres://u@localhost/app',
        shadowUrl: 'postgres://u@127.0.0.1:5432/app',
      }),
    ).toThrow(ToolError)
    expect(
      checkShadowUrl({
        databaseUrl: url,
        shadowUrl: 'postgresql://app:secret@db.example.com:5432/shop_shadow',
      }),
    ).toMatch(/shop_shadow/)
    expect(checkShadowUrl({ shadowUrl: url })).toBe(url)
    expect(databaseKey('sqlite:./a.db')).toBe(databaseKey(`sqlite:${process.cwd()}/a.db`))
  })
})

describe('shadow_apply on SQLite', () => {
  const shadow = { shadowUrl: 'sqlite::memory:' }
  const setupSql = SQLITE_SETUP.slice(0, 2).join(';\n')

  it('runs up, the backfill two times, down and up on synthetic rows', async () => {
    const result = await shadowApplyTool(shadow, { plan: SQLITE_PLAN, setupSql, rows: 30 })
    expect(stepsOf(result)).toEqual(ALL_PASS)
    if (!('steps' in result)) throw new Error('no steps')
    expect(result).toMatchObject({
      ok: true,
      planId: 'sql_sqlite_normalize_email',
      dialect: 'sqlite',
      rows: 30,
    })
    expect(result.steps.find(step => step.name === 'backfill')!.detail).toBe(
      'The backfill statement changed 30 rows.',
    )
    expect(result.steps.every(step => typeof step.ms === 'number')).toBe(true)
    // The expand statements have rule facts and measured facts.
    expect(result.statements[0]).toMatchObject({ kind: 'add_column', locks: { source: 'rule' } })
    const traces = result.statements.flatMap(record =>
      record.findings.filter(item => item.source === 'trace'),
    )
    expect(traces.map(item => item.code)).toContain('measured_duration_ms')
    expect(typeof traces[0]!.value).toBe('number')
    expect(result.notChecked.join(' ')).toMatch(/contract migration/)
    const proposed = await proposePlanTool({}, { plan: SQLITE_PLAN })
    expect(proposed).toMatchObject({ planHash: result.planHash })
  })

  it.each(['sql_sqlite_move_email', 'sql_sqlite_rewrite_customers', 'sqlite_normalize_email'])(
    'runs the plan %s with the table definition of the catalog of the app',
    async name => {
      const before = statSync(main.path).mtimeMs
      const result = await shadowApplyTool(
        { ...shadow, databaseUrl: main.url },
        { plan: vector(`${name}/plan.yaml`) },
      )
      expect(stepsOf(result)).toEqual(ALL_PASS)
      // The rows are synthetic: no value of the app is in the result, and the app file did not change.
      expectNoSecret(result)
      expect(statSync(main.path).mtimeMs).toBe(before)
      const schema = await inspectSchemaTool(
        { databaseUrl: main.url },
        { tables: ['users', 'profiles', 'clients'] },
      )
      expect(
        schema.tables.flatMap(table => table.columns.map(column => column.name)),
      ).not.toContain('email_normalized')
      expect(schema.tables.map(table => table.name)).not.toContain('clients')
    },
  )

  it('does not check the transform of a hook', async () => {
    const plan = SQLITE_PLAN.replace(
      'forward: { columns: { email_normalized: "lower(trim(email))" } }',
      'forward: { hook: "Emails.normalize" }',
    ).replace('sync: { mode: trigger }', 'sync: { mode: app }')
    const result = await shadowApplyTool(shadow, { plan, setupSql })
    expect(stepsOf(result)).toEqual([
      'setup: pass',
      'fixtures: pass',
      'up: pass',
      'backfill: not_checked',
      'forward_diff: not_checked',
      'invariants: not_checked',
      'backfill_again: not_checked',
      'down: pass',
      'up_again: pass',
      'cleanup: pass',
    ])
    if (!('steps' in result)) throw new Error('no steps')
    expect(result.ok).toBe(true)
    expect(result.notChecked.join(' ')).toMatch(
      /transform.forward is the hook Emails.normalize.*not checked/,
    )
  })

  it('reports the step that fails and skips the steps after it', async () => {
    const result = await shadowApplyTool(shadow, {
      plan: SQLITE_PLAN,
      setupSql: 'CREATE TABLE users (id integer PRIMARY KEY, name text)',
    })
    expect(stepsOf(result).slice(0, 5)).toEqual([
      'setup: pass',
      'fixtures: pass',
      'up: pass',
      'backfill: fail',
      'forward_diff: skipped',
    ])
    expect(stepsOf(result).at(-1)).toBe('cleanup: pass')
    expect(result.ok).toBe(false)
  })

  it('reports an invariant that the synthetic rows break', async () => {
    const plan = SQLITE_PLAN.replace(
      '"email_normalized = lower(email_normalized)"',
      '"length(email_normalized) < 3"',
    )
    const result = await shadowApplyTool(shadow, { plan, setupSql })
    expect(stepsOf(result)).toContain('invariants: fail')
    expect(result.ok).toBe(false)
  })

  it('gives the problems of a plan, and refuses a plan for a different store', async () => {
    expect(await shadowApplyTool(shadow, { plan: 'id: x\nspec: 1\n', setupSql })).toMatchObject({
      ok: false,
      problems: expect.arrayContaining([expect.objectContaining({ code: 'schema' })]),
    })
    expect(
      await shadowApplyTool(shadow, { plan: vector('sql_normalize_email/plan.yaml'), setupSql }),
    ).toMatchObject({
      ok: false,
      problems: expect.arrayContaining([expect.objectContaining({ code: 'store_mismatch' })]),
    })
    await expect(shadowApplyTool(shadow, { plan: SQLITE_PLAN })).rejects.toMatchObject({
      code: 'no_table_definition',
    })
  })
})

describe('fixtureValue', () => {
  it('makes a value from the type of the column, the same each time', () => {
    const value = (type: string, name = 'c'): unknown =>
      fixtureValue({ name, type, nullable: true, default: null }, 7, 'postgres')
    expect(value('integer')).toBe(7)
    expect(value('character varying(320)', 'email')).toBe(' User7@Example.COM ')
    expect(value('character varying(5)')).toBe(' 7 Mi')
    expect(value('boolean')).toBe(false)
    expect(value('numeric(10,2)')).toBe(7.5)
    expect(value('uuid')).toBe('00000000-0000-4000-8000-000000000007')
    expect(value('timestamp(6) without time zone')).toBe('2026-01-08 12:00:00')
    expect(value('date')).toBe('2026-01-08')
    expect(value('jsonb')).toBe('{"n":7}')
    expect(typeof value('mood')).toBe('symbol')
    expect(typeof value('text[]')).toBe('symbol')
  })
})
