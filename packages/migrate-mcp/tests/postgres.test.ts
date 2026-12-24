import { explainStatement } from '@benchdog-ts/migrate/compiler'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  POSTGRES_CATALOG,
  inspectSchema,
  inspectSchemaTool,
  openConn,
  proposePlanTool,
  shadowApplyTool,
  statisticsTool,
  tableDdl,
} from '../src/index.js'
import type { ShadowResult } from '../src/index.js'
import { SECRETS, expectNoSecret, vector } from './support.js'

/**
 * These tests run when BENCHDOG_TEST_POSTGRES_URL is set. The database of the app is the
 * schema `benchdog_migrate_mcpspec` of that database. The tests do not change another schema.
 */
const URL_ = process.env.BENCHDOG_TEST_POSTGRES_URL ?? ''
const SCHEMA = 'benchdog_migrate_mcpspec'
const mainUrl = `${URL_}${URL_.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`
const config = { databaseUrl: mainUrl }

const SETUP = [
  `CREATE TABLE teams (id serial PRIMARY KEY, name varchar(80) NOT NULL)`,
  `CREATE TABLE users (
     id serial PRIMARY KEY,
     email varchar(320) NOT NULL,
     name text,
     team_id integer,
     score numeric(10, 2) DEFAULT 0 CHECK (score >= 0),
     created_at timestamp(6) DEFAULT now(),
     CONSTRAINT users_team_fk FOREIGN KEY (team_id) REFERENCES teams (id)
   )`,
  `CREATE UNIQUE INDEX idx_users_email ON users (lower(email))`,
  `CREATE FUNCTION users_touch() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql`,
  `CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION users_touch()`,
  `CREATE TABLE profiles (id serial PRIMARY KEY, user_id integer NOT NULL, bio text)`,
  `CREATE TABLE customers (id serial PRIMARY KEY, name varchar(255))`,
]

const stepsOf = (result: ShadowResult): string[] => {
  if (!('steps' in result)) throw new Error(JSON.stringify(result))
  return result.steps.map(
    step => `${step.name}: ${step.status}${step.status === 'fail' ? ` (${step.detail})` : ''}`,
  )
}

describe.skipIf(URL_ === '')('the tools on PostgreSQL', () => {
  let admin: pg.Client

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: URL_ })
    await admin.connect()
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await admin.query(`CREATE SCHEMA ${SCHEMA}`)
    await admin.query(`SET search_path TO ${SCHEMA}`)
    for (const sql of SETUP) await admin.query(sql)
    await admin.query(`INSERT INTO teams (name) VALUES ('core')`)
    await admin.query('INSERT INTO users (email, name, team_id) VALUES ($1, $2, 1)', [
      SECRETS[0],
      SECRETS[2],
    ])
    for (let i = 0; i < 200; i++) {
      await admin.query('INSERT INTO users (email, name, team_id) VALUES ($1, $2, 1)', [
        `${SECRETS[1]}-${i}@example.com`,
        i % 4 === 0 ? null : SECRETS[2],
      ])
    }
    await admin.query('ANALYZE users')
  })

  afterAll(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await admin.end()
  })

  const shadowSchemas = async (): Promise<number> =>
    Number(
      (
        await admin.query(
          `SELECT count(*) AS n FROM pg_namespace WHERE nspname LIKE 'bdm_shadow_%'`,
        )
      ).rows[0].n,
    )

  it('inspect_schema gives the catalog of the search path', async () => {
    const schema = await inspectSchemaTool(config, {})
    expect(schema.tables.map(table => table.name)).toEqual([
      'customers',
      'profiles',
      'teams',
      'users',
    ])
    const users = schema.tables.find(table => table.name === 'users')!
    expect(users.columns.map(column => [column.name, column.type, column.nullable])).toEqual([
      ['id', 'integer', false],
      ['email', 'character varying(320)', false],
      ['name', 'text', true],
      ['team_id', 'integer', true],
      ['score', 'numeric(10,2)', true],
      ['created_at', 'timestamp(6) without time zone', true],
    ])
    expect(users.columns[0]!.default).toMatch(/^nextval\(/)
    expect(users.columns[4]!.default).toBe('0')
    expect(users.primaryKey).toEqual(['id'])
    expect(
      users.indexes.map(index => [
        index.name,
        index.unique,
        index.primary,
        index.columns,
        index.valid,
      ]),
    ).toEqual([
      ['idx_users_email', true, false, ['lower(email::text)'], true],
      ['users_pkey', true, true, ['id'], true],
    ])
    expect(users.foreignKeys).toEqual([
      {
        name: 'users_team_fk',
        columns: ['team_id'],
        referencedTable: 'teams',
        referencedColumns: ['id'],
        valid: true,
      },
    ])
    expect(users.checks).toMatchObject([{ name: 'users_score_check', valid: true }])
    expect(users.triggers).toMatchObject([{ name: 'users_touch' }])
    expect(users.triggers[0]!.definition).toMatch(/BEFORE UPDATE/)
    expectNoSecret(schema)
    expect(
      (await inspectSchemaTool(config, { tables: ['teams'] })).tables.map(table => table.name),
    ).toEqual(['teams'])
  })

  it('opens the database of the app as read-only', async () => {
    const conn = await openConn(mainUrl, { readOnly: true })
    try {
      await expect(conn.query('CREATE TABLE nope (id integer)')).rejects.toThrow(
        /read-only transaction/,
      )
      await expect(conn.query("INSERT INTO teams (name) VALUES ('x')")).rejects.toThrow(
        /read-only transaction/,
      )
      await expect(conn.query('DELETE FROM users')).rejects.toThrow(/read-only transaction/)
    } finally {
      await conn.close()
    }
  })

  it('statistics gives the planner numbers and no value of a row', async () => {
    const stats = await statisticsTool(config, { table: 'users' })
    expect(stats).toMatchObject({ dialect: 'postgres', table: 'users', rowEstimate: 201 })
    expect(stats.tableBytes).toBeGreaterThan(0)
    expect(stats.totalBytes).toBeGreaterThan(stats.tableBytes!)
    expect(stats.analyzedAt).toMatch(/^\d{4}-/)
    const column = (name: string) => stats.columns.find(item => item.name === name)!
    expect(column('email')).toMatchObject({ nullFraction: 0, distinctEstimate: 201 })
    expect(column('name').nullFraction).toBeCloseTo(50 / 201, 2)
    expect(column('name').distinctEstimate).toBe(1)
    expect(column('team_id')).toMatchObject({ nullFraction: 0, distinctEstimate: 1 })
    expectNoSecret(stats)
    // The names of the columns and the notes are the only strings.
    for (const item of stats.columns) {
      expect(Object.keys(item).sort()).toEqual([
        'averageWidth',
        'distinctEstimate',
        'name',
        'nullFraction',
      ])
      expect(typeof item.nullFraction).toBe('number')
    }
  })

  it('the catalog queries do not read the values of pg_stats or a table of the app', async () => {
    const seen: string[] = []
    const conn = await openConn(mainUrl, { readOnly: true })
    const logged = {
      ...conn,
      query: (sql: string, params?: readonly unknown[]) => (
        seen.push(sql),
        conn.query(sql, params)
      ),
    }
    try {
      await inspectSchema(logged)
      const { tableStatistics } = await import('../src/index.js')
      await tableStatistics(logged, 'users')
    } finally {
      await conn.close()
    }
    expect(seen.length).toBeGreaterThan(4)
    for (const sql of [...seen, ...Object.values(POSTGRES_CATALOG)]) {
      expect(sql).not.toMatch(/most_common|histogram|correlation|elem_/i)
      // Each relation of a FROM or a JOIN is a catalog relation or a function.
      for (const match of sql.matchAll(/\b(?:FROM|JOIN)\s+([\w.]+)/gi)) {
        expect(match[1]).toMatch(/^(?:pg_catalog\.pg_\w+|unnest|generate_series)$/)
      }
    }
  })

  it('statistics says when a table has no planner statistics', async () => {
    const stats = await statisticsTool(config, { table: 'customers' })
    expect(stats.rowEstimate).toBeNull()
    expect(stats.notes.join(' ')).toMatch(/ANALYZE/)
    await expect(statisticsTool(config, { table: 'nothing' })).rejects.toMatchObject({
      code: 'table_missing',
    })
  })

  it('propose_plan checks the plan against the schema', async () => {
    expect(
      await proposePlanTool(config, { plan: vector('sql_normalize_email/plan.yaml') }),
    ).toMatchObject({
      ok: true,
      schemaCheck: 'checked',
    })
    const bad = await proposePlanTool(config, {
      plan: vector('sql_normalize_email/plan.yaml').replaceAll('table: users', 'table: people'),
    })
    expect(bad).toMatchObject({ ok: false, problems: [{ code: 'source_table_missing' }] })
    const rewrite = await proposePlanTool(config, {
      plan: vector('sql_rewrite_customers/plan.yaml').replace('table: clients', 'table: teams'),
    })
    expect(rewrite).toMatchObject({ ok: false, problems: [{ code: 'target_table_exists' }] })
  })

  it('makes the CREATE TABLE of the shadow from the catalog', async () => {
    const conn = await openConn(mainUrl, { readOnly: true })
    const schema = await inspectSchema(conn, ['users'])
    await conn.close()
    expect(tableDdl(schema.tables[0]!, 'postgres')).toBe(
      'CREATE TABLE "users" ("id" integer NOT NULL, "email" character varying(320) NOT NULL, "name" text, "team_id" integer, "score" numeric(10,2), "created_at" timestamp(6) without time zone, PRIMARY KEY ("id"))',
    )
  })

  it('shadow_apply refuses the database of the app', async () => {
    await expect(
      shadowApplyTool(
        { databaseUrl: mainUrl, shadowUrl: URL_ },
        { plan: vector('sql_normalize_email/plan.yaml') },
      ),
    ).rejects.toMatchObject({ code: 'shadow_is_main' })
    expect(await shadowSchemas()).toBe(0)
  })

  const setupSql = SETUP.slice(0, 2).join(';\n') + ';\n' + SETUP.slice(5).join(';\n')

  it.each([
    'sql_normalize_email',
    'sql_move_email',
    'sql_rewrite_customers',
    'trigger_normalize_email',
  ])('shadow_apply runs the plan %s in a schema of its own', async name => {
    const result = await shadowApplyTool(
      { shadowUrl: URL_ },
      { plan: vector(`${name}/plan.yaml`), setupSql, rows: 40 },
    )
    expect(stepsOf(result)).toEqual([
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
    ])
    if (!('steps' in result)) throw new Error('no steps')
    expect(result.ok).toBe(true)
    // The shadow schema is gone, and the schema of the app has no new column or table.
    expect(await shadowSchemas()).toBe(0)
    const schema = await inspectSchemaTool(config, {})
    expect(schema.tables.map(table => table.name)).toEqual([
      'customers',
      'profiles',
      'teams',
      'users',
    ])
    expect(schema.tables.flatMap(table => table.columns.map(column => column.name))).not.toContain(
      'email_normalized',
    )
    // The trace agrees with the rules of the explainer.
    const traces = result.statements.flatMap(record =>
      record.findings.filter(item => item.source === 'trace'),
    )
    expect(traces.map(item => item.code)).not.toContain('rule_differs_from_trace')
    expect(traces.map(item => item.code)).toContain('measured_duration_ms')
  })

  it('shadow_apply measures the lock and the rewrite of each expand statement', async () => {
    const result = await shadowApplyTool(
      { shadowUrl: URL_ },
      { plan: vector('sql_normalize_email/plan.yaml'), setupSql },
    )
    if (!('steps' in result)) throw new Error('no steps')
    const facts = result.statements.map(record => [
      record.kind,
      record.locks.level,
      ...record.findings
        .filter(item => item.source === 'trace' && item.code !== 'measured_duration_ms')
        .map(item => `${item.code}=${String(item.value)}`),
    ])
    expect(facts).toEqual([
      [
        'add_column',
        'ACCESS EXCLUSIVE',
        'measured_lock=ACCESS EXCLUSIVE',
        'measured_rewrite=false',
      ],
      ['create_function', 'none'],
      [
        'create_trigger',
        'SHARE ROW EXCLUSIVE',
        'measured_lock=SHARE ROW EXCLUSIVE',
        'measured_rewrite=false',
      ],
    ])
  })

  it('shadow_apply drops its schema when a step fails', async () => {
    const result = await shadowApplyTool(
      { shadowUrl: URL_ },
      {
        plan: vector('sql_normalize_email/plan.yaml'),
        setupSql: 'CREATE TABLE users (id integer PRIMARY KEY, name text)',
      },
    )
    expect(result.ok).toBe(false)
    expect(stepsOf(result).slice(0, 4)).toEqual([
      'setup: pass',
      'fixtures: pass',
      'up: pass',
      expect.stringMatching(/^backfill: fail \(column "email" does not exist/),
    ])
    expect(stepsOf(result).at(-1)).toBe('cleanup: pass')
    expect(await shadowSchemas()).toBe(0)
  })

  /**
   * The lock rules of the explainer against the locks that PostgreSQL takes. Each statement
   * runs in a transaction in a schema of its own, and pg_locks gives the fact.
   */
  describe('the rules of the explainer against pg_locks', () => {
    const LOCKS = `${SCHEMA}_locks`
    const ORDER = [
      'ACCESS SHARE',
      'ROW SHARE',
      'ROW EXCLUSIVE',
      'SHARE UPDATE EXCLUSIVE',
      'SHARE',
      'SHARE ROW EXCLUSIVE',
      'EXCLUSIVE',
      'ACCESS EXCLUSIVE',
    ]
    let client: pg.Client

    beforeAll(async () => {
      client = new pg.Client({ connectionString: URL_ })
      await client.connect()
      await client.query(`DROP SCHEMA IF EXISTS ${LOCKS} CASCADE`)
      await client.query(`CREATE SCHEMA ${LOCKS}`)
      await client.query(`SET search_path TO ${LOCKS}`)
      await client.query('CREATE TABLE teams (id integer PRIMARY KEY)')
      await client.query(
        'CREATE TABLE users (id serial PRIMARY KEY, email varchar(50), age integer, state text, team_id integer)',
      )
      await client.query(
        `INSERT INTO users (email, age) SELECT 'u' || n, n FROM generate_series(1, 50) AS n`,
      )
      await client.query(
        'CREATE FUNCTION f() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql',
      )
    })

    afterAll(async () => {
      await client.query(`DROP SCHEMA IF EXISTS ${LOCKS} CASCADE`)
      await client.end()
    })

    const fileNode = async (table: string): Promise<string | undefined> =>
      (
        await client.query(
          `SELECT c.relfilenode FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`,
          [LOCKS, table],
        )
      ).rows[0]?.relfilenode as string | undefined

    // In order: each statement changes the table for the statements after it.
    it.each([
      'ALTER TABLE users ADD COLUMN nick text NULL',
      'ALTER TABLE users ADD COLUMN score integer NOT NULL DEFAULT 0',
      "ALTER TABLE users ADD COLUMN label text DEFAULT 'new'",
      'ALTER TABLE users ADD COLUMN seq bigserial',
      'ALTER TABLE users ADD CONSTRAINT c CHECK (email IS NOT NULL) NOT VALID',
      'ALTER TABLE users VALIDATE CONSTRAINT c',
      'ALTER TABLE users ALTER COLUMN email SET NOT NULL',
      'ALTER TABLE users DROP CONSTRAINT c',
      'ALTER TABLE users ALTER COLUMN email DROP NOT NULL',
      "ALTER TABLE users ALTER COLUMN state SET DEFAULT 'x'",
      'ALTER TABLE users ALTER COLUMN state DROP DEFAULT',
      'ALTER TABLE users ADD CONSTRAINT age_ok CHECK (age > 0)',
      'ALTER TABLE users ADD CONSTRAINT fk FOREIGN KEY (team_id) REFERENCES teams (id) NOT VALID',
      'ALTER TABLE users VALIDATE CONSTRAINT fk',
      'ALTER TABLE users ADD CONSTRAINT u UNIQUE (email)',
      'CREATE INDEX i ON users (age)',
      'DROP INDEX i',
      'CREATE TRIGGER t BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION f()',
      'DROP TRIGGER t ON users',
      'ALTER TABLE users RENAME COLUMN nick TO alias',
      "UPDATE users SET state = 'y' WHERE id < 10",
      "INSERT INTO users (email, age) VALUES ('new', 1)",
      'DELETE FROM users WHERE id = 3',
      'SELECT count(*) FROM users',
      'SELECT id FROM users WHERE id = 5 FOR UPDATE',
      'CREATE TABLE notes (id integer PRIMARY KEY, user_id integer REFERENCES users (id))',
      'ALTER TABLE users DROP COLUMN alias',
      'ALTER TABLE users ADD COLUMN a integer, DROP COLUMN label',
    ])('%s', async sql => {
      const record = explainStatement(sql, { dialect: 'postgres' })
      // DROP INDEX and SELECT have no table in the record: the lock is on users.
      const table = record.locks.table ?? record.table ?? 'users'
      const before = await fileNode(table)
      await client.query('BEGIN')
      await client.query(sql)
      const held = await client.query(
        `SELECT l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE l.pid = pg_backend_pid() AND l.locktype = 'relation' AND l.granted AND n.nspname = $1 AND c.relname = $2`,
        [LOCKS, table],
      )
      await client.query('COMMIT')
      const levels = held.rows.map(row =>
        (row.mode as string)
          .replace(/Lock$/, '')
          .replace(/([a-z])([A-Z])/g, '$1 $2')
          .toUpperCase(),
      )
      const strongest = levels.sort((a, b) => ORDER.indexOf(b) - ORDER.indexOf(a))[0]
      expect(record.kind).not.toBe('unknown')
      expect(`${record.locks.level} (rule ${record.locks.rule})`).toBe(
        `${strongest} (rule ${record.locks.rule})`,
      )
      if (record.rewrite.value !== 'unknown') {
        expect(record.rewrite.value).toBe((await fileNode(table)) !== before)
      }
    })

    it('a volatile default and a type change write the table again: the rule says unknown', async () => {
      for (const sql of [
        'ALTER TABLE users ADD COLUMN r double precision DEFAULT random()',
        'ALTER TABLE users ALTER COLUMN age TYPE bigint',
      ]) {
        const before = await fileNode('users')
        await client.query(sql)
        expect((await fileNode('users')) !== before).toBe(true)
        expect(explainStatement(sql, { dialect: 'postgres' }).rewrite.value).toBe('unknown')
      }
      // A change to a type with the same binary form does not: the reason why the rule cannot say true.
      const before = await fileNode('users')
      await client.query('ALTER TABLE users ALTER COLUMN email TYPE varchar(80)')
      expect(await fileNode('users')).toBe(before)
    })
  })
})
