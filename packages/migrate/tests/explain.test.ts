import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { STATEMENT_BREAK, compilePlan, contractSql, expandSql } from '../src/compiler/index.js'
import { explainMigration, explainStatement, splitSql } from '../src/explain.js'
import type { Dialect } from '../src/expr.js'
import type { Explanation } from '../src/explain.js'

const vector = (path: string): string =>
  readFileSync(
    fileURLToPath(new URL(`../../../spec/vectors/migrate/compile/${path}`, import.meta.url)),
    'utf8',
  )

type Tri = boolean | 'unknown'

/** The values of a record that a row of a table names. */
interface Expected {
  kind: string
  table?: string
  level?: string
  reads?: Tri
  writes?: Tri
  rewrite?: Tri
  reversible?: Tri
  risk?: string
  compatible?: Tri
  codes?: string[]
}

function check(record: Explanation, expected: Expected): void {
  const actual: Expected = { kind: record.kind }
  if ('table' in expected) actual.table = record.table
  if ('level' in expected) actual.level = record.locks.level
  if ('reads' in expected) actual.reads = record.locks.blocksReads
  if ('writes' in expected) actual.writes = record.locks.blocksWrites
  if ('rewrite' in expected) actual.rewrite = record.rewrite.value
  if ('reversible' in expected) actual.reversible = record.reversible.value
  if ('risk' in expected) actual.risk = record.dataLoss.risk
  if ('compatible' in expected) actual.compatible = record.nMinusOne.compatible
  if (expected.codes) {
    actual.codes = expected.codes.filter(code => record.findings.some(item => item.code === code))
  }
  expect(actual).toEqual(expected)
}

const AE = { level: 'ACCESS EXCLUSIVE', reads: true, writes: true }

const POSTGRES: [string, Expected][] = [
  [
    'ALTER TABLE "users" ADD COLUMN "nick" varchar(40) NULL',
    {
      kind: 'add_column',
      table: 'users',
      ...AE,
      rewrite: false,
      reversible: true,
      risk: 'none',
      compatible: true,
      codes: ['lock_queue'],
    },
  ],
  [
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS score integer NOT NULL DEFAULT 0',
    { kind: 'add_column', ...AE, rewrite: false, compatible: true, codes: [] },
  ],
  [
    "ALTER TABLE users ADD COLUMN state text DEFAULT 'new'::text",
    { kind: 'add_column', rewrite: false, compatible: true },
  ],
  [
    'ALTER TABLE users ADD COLUMN token uuid DEFAULT gen_random_uuid()',
    { kind: 'add_column', ...AE, rewrite: 'unknown' },
  ],
  ['ALTER TABLE users ADD COLUMN seq bigserial', { kind: 'add_column', rewrite: true }],
  [
    'ALTER TABLE users ADD COLUMN score integer NOT NULL',
    { kind: 'add_column', rewrite: false, compatible: false, codes: ['not_null_no_default'] },
  ],
  [
    'ALTER TABLE users ADD COLUMN team_id bigint REFERENCES teams (id)',
    { kind: 'add_column', codes: ['inline_foreign_key'] },
  ],
  [
    'ALTER TABLE public.users DROP COLUMN email',
    {
      kind: 'drop_column',
      table: 'users',
      ...AE,
      rewrite: false,
      reversible: false,
      risk: 'high',
      compatible: false,
    },
  ],
  [
    'DROP TABLE IF EXISTS "customers"',
    {
      kind: 'drop_table',
      table: 'customers',
      ...AE,
      rewrite: false,
      reversible: false,
      risk: 'high',
      compatible: false,
    },
  ],
  [
    'CREATE TABLE "clients" ("id" bigint NOT NULL PRIMARY KEY, "name" text NULL)',
    {
      kind: 'create_table',
      table: 'clients',
      level: 'none',
      reads: false,
      writes: false,
      rewrite: false,
      reversible: true,
      risk: 'none',
      compatible: true,
    },
  ],
  [
    'CREATE TABLE notes (id bigint PRIMARY KEY, user_id bigint REFERENCES users (id))',
    {
      kind: 'create_table',
      table: 'notes',
      level: 'SHARE ROW EXCLUSIVE',
      reads: false,
      writes: true,
    },
  ],
  [
    'CREATE TABLE copy AS SELECT * FROM users',
    { kind: 'unknown', level: 'unknown', risk: 'unknown' },
  ],
  [
    'ALTER TABLE users RENAME TO people',
    {
      kind: 'rename_table',
      ...AE,
      rewrite: false,
      reversible: true,
      risk: 'none',
      compatible: false,
    },
  ],
  [
    'ALTER TABLE users RENAME COLUMN email TO mail',
    {
      kind: 'rename_column',
      ...AE,
      rewrite: false,
      reversible: true,
      risk: 'none',
      compatible: false,
    },
  ],
  [
    'ALTER TABLE users ALTER COLUMN age TYPE bigint USING age::bigint',
    {
      kind: 'alter_column_type',
      ...AE,
      rewrite: 'unknown',
      reversible: 'unknown',
      risk: 'unknown',
      compatible: 'unknown',
      codes: ['type_change'],
    },
  ],
  [
    'ALTER TABLE users ALTER COLUMN email SET NOT NULL',
    {
      kind: 'set_not_null',
      ...AE,
      rewrite: false,
      reversible: true,
      risk: 'none',
      compatible: 'unknown',
      codes: ['not_null_full_scan'],
    },
  ],
  [
    'ALTER TABLE users ALTER COLUMN email DROP NOT NULL',
    { kind: 'drop_not_null', ...AE, rewrite: false, reversible: 'unknown', compatible: true },
  ],
  [
    "ALTER TABLE users ALTER COLUMN state SET DEFAULT 'new'",
    { kind: 'set_default', ...AE, rewrite: false, compatible: true },
  ],
  [
    'ALTER TABLE users ALTER COLUMN state DROP DEFAULT',
    { kind: 'drop_default', ...AE, rewrite: false, compatible: 'unknown' },
  ],
  [
    'ALTER TABLE users ADD CONSTRAINT c CHECK (email IS NOT NULL) NOT VALID',
    {
      kind: 'add_constraint',
      ...AE,
      rewrite: false,
      reversible: true,
      risk: 'none',
      compatible: 'unknown',
      codes: ['constraint_not_valid'],
    },
  ],
  [
    'ALTER TABLE users ADD CONSTRAINT c CHECK (age > 0)',
    { kind: 'add_constraint', ...AE, codes: ['constraint_scan_under_lock'] },
  ],
  [
    'ALTER TABLE notes ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users (id) NOT VALID',
    {
      kind: 'add_constraint',
      level: 'SHARE ROW EXCLUSIVE',
      reads: false,
      writes: true,
      codes: ['constraint_not_valid'],
    },
  ],
  [
    'ALTER TABLE users ADD CONSTRAINT u UNIQUE (email)',
    { kind: 'add_constraint', ...AE, codes: ['constraint_builds_index'] },
  ],
  [
    'ALTER TABLE users ADD CONSTRAINT x EXCLUDE USING gist (span WITH &&)',
    { kind: 'unknown', table: 'users', level: 'unknown' },
  ],
  [
    'ALTER TABLE users VALIDATE CONSTRAINT c',
    {
      kind: 'validate_constraint',
      level: 'SHARE UPDATE EXCLUSIVE',
      reads: false,
      writes: false,
      rewrite: false,
      compatible: true,
      codes: ['validate_scans'],
    },
  ],
  [
    'ALTER TABLE users DROP CONSTRAINT IF EXISTS c',
    {
      kind: 'drop_constraint',
      ...AE,
      rewrite: false,
      reversible: true,
      risk: 'none',
      compatible: true,
    },
  ],
  [
    'CREATE INDEX idx_users_email ON users (email)',
    {
      kind: 'create_index',
      table: 'users',
      level: 'SHARE',
      reads: false,
      writes: true,
      rewrite: false,
      reversible: true,
      compatible: true,
      codes: ['index_blocks_writes'],
    },
  ],
  [
    'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_users_email ON users (lower(email))',
    {
      kind: 'create_index',
      table: 'users',
      level: 'SHARE UPDATE EXCLUSIVE',
      reads: false,
      writes: false,
      compatible: 'unknown',
      codes: ['concurrent_index', 'unique_can_fail'],
    },
  ],
  ['DROP INDEX idx_users_email', { kind: 'drop_index', ...AE, reversible: true, compatible: true }],
  [
    'DROP INDEX CONCURRENTLY idx_users_email',
    { kind: 'drop_index', level: 'SHARE UPDATE EXCLUSIVE', reads: false, writes: false },
  ],
  [
    'CREATE TRIGGER t BEFORE INSERT OR UPDATE ON "users" FOR EACH ROW EXECUTE FUNCTION f()',
    {
      kind: 'create_trigger',
      table: 'users',
      level: 'SHARE ROW EXCLUSIVE',
      reads: false,
      writes: true,
      rewrite: false,
      reversible: true,
      compatible: 'unknown',
    },
  ],
  [
    'DROP TRIGGER IF EXISTS t ON "users"',
    { kind: 'drop_trigger', table: 'users', ...AE, reversible: true, compatible: 'unknown' },
  ],
  [
    'CREATE OR REPLACE FUNCTION f() RETURNS trigger AS $x$ BEGIN UPDATE users SET a = 1; RETURN NEW; END $x$ LANGUAGE plpgsql',
    {
      kind: 'create_function',
      level: 'none',
      rewrite: false,
      reversible: 'unknown',
      risk: 'none',
      compatible: 'unknown',
    },
  ],
  [
    'CREATE FUNCTION f() RETURNS integer AS $$ SELECT 1 $$ LANGUAGE sql',
    { kind: 'create_function', level: 'none', reversible: true, compatible: true },
  ],
  ['DROP FUNCTION IF EXISTS f()', { kind: 'drop_function', level: 'none', compatible: 'unknown' }],
  [
    "UPDATE users SET email = lower(email) WHERE email <> ''",
    {
      kind: 'update',
      table: 'users',
      level: 'ROW EXCLUSIVE',
      reads: false,
      writes: false,
      rewrite: false,
      reversible: false,
      risk: 'unknown',
      compatible: 'unknown',
      codes: ['data_change'],
    },
  ],
  ['UPDATE users SET email = lower(email)', { kind: 'update', codes: ['data_change', 'all_rows'] }],
  [
    'DELETE FROM users WHERE id < 10',
    { kind: 'delete', table: 'users', level: 'ROW EXCLUSIVE', reversible: false, risk: 'high' },
  ],
  [
    "INSERT INTO users (email) VALUES ('a@example.com')",
    {
      kind: 'insert',
      table: 'users',
      level: 'ROW EXCLUSIVE',
      risk: 'none',
      codes: ['data_change'],
    },
  ],
  [
    'INSERT INTO t (id, a) SELECT id, a FROM s ON CONFLICT (id) DO UPDATE SET a = excluded.a',
    { kind: 'insert', reversible: false, risk: 'unknown' },
  ],
  ['TRUNCATE TABLE users', { kind: 'truncate', ...AE, reversible: false, risk: 'high' }],
  [
    'SELECT count(*) FROM users',
    {
      kind: 'select',
      level: 'ACCESS SHARE',
      reads: false,
      writes: false,
      risk: 'none',
      compatible: true,
    },
  ],
  ['SELECT id FROM users WHERE id = 1 FOR UPDATE', { kind: 'select', level: 'ROW SHARE' }],
  [
    "DO $$ BEGIN UPDATE users SET email = 'x'; END $$",
    {
      kind: 'do_block',
      level: 'unknown',
      reads: 'unknown',
      writes: 'unknown',
      rewrite: 'unknown',
      reversible: 'unknown',
      risk: 'unknown',
      compatible: 'unknown',
      codes: ['opaque_code'],
    },
  ],
  ['BEGIN', { kind: 'transaction', level: 'none' }],
  // The rest: the explainer has no rule, and it says so.
  [
    'VACUUM FULL users',
    { kind: 'unknown', level: 'unknown', rewrite: 'unknown', codes: ['unknown_statement'] },
  ],
  [
    'ALTER TABLE users SET (fillfactor = 70)',
    { kind: 'unknown', table: 'users', level: 'unknown' },
  ],
  ['ALTER TABLE users RENAME CONSTRAINT a TO b', { kind: 'unknown', level: 'unknown' }],
  ["ALTER TYPE mood ADD VALUE 'ok'", { kind: 'unknown' }],
  ['CLUSTER users USING idx', { kind: 'unknown' }],
  ['WITH gone AS (DELETE FROM users RETURNING id) SELECT count(*) FROM gone', { kind: 'unknown' }],
  ['', { kind: 'unknown' }],
]

const MYSQL: [string, Expected][] = [
  [
    'ALTER TABLE `users` ADD COLUMN `nick` varchar(40) NULL',
    {
      kind: 'add_column',
      table: 'users',
      level: 'unknown',
      reads: 'unknown',
      writes: 'unknown',
      rewrite: 'unknown',
      reversible: true,
      risk: 'none',
      compatible: true,
      codes: ['implicit_commit'],
    },
  ],
  [
    'ALTER TABLE `users` MODIFY `nick` varchar(40) NOT NULL',
    {
      kind: 'modify_column',
      level: 'unknown',
      rewrite: 'unknown',
      reversible: 'unknown',
      risk: 'unknown',
      compatible: 'unknown',
    },
  ],
  [
    'ALTER TABLE `users` DROP COLUMN `email`',
    { kind: 'drop_column', rewrite: 'unknown', reversible: false, risk: 'high' },
  ],
  [
    'UPDATE `users` SET `a` = 1 WHERE `id` = 2',
    { kind: 'update', level: 'ROW LOCKS', reads: false, writes: false },
  ],
  ['DROP TRIGGER IF EXISTS `t`', { kind: 'drop_trigger', level: 'unknown' }],
  [
    'CREATE INDEX i ON users (email)',
    { kind: 'create_index', level: 'unknown', rewrite: 'unknown' },
  ],
]

const SQLITE: [string, Expected][] = [
  [
    'ALTER TABLE "users" ADD COLUMN "nick" varchar(40) NULL',
    {
      kind: 'add_column',
      level: 'DATABASE WRITE LOCK',
      reads: 'unknown',
      writes: true,
      rewrite: false,
      compatible: true,
    },
  ],
  ['ALTER TABLE "users" DROP COLUMN "email"', { kind: 'drop_column', rewrite: true, risk: 'high' }],
  [
    'ALTER TABLE users ALTER COLUMN email SET NOT NULL',
    { kind: 'set_not_null', codes: ['sqlite_unsupported'] },
  ],
  [
    'CREATE TRIGGER "t" AFTER UPDATE ON "users" FOR EACH ROW WHEN new.a IS NOT old.a BEGIN UPDATE "users" SET "b" = 1 WHERE "id" = new."id"; END',
    { kind: 'create_trigger', table: 'users', level: 'DATABASE WRITE LOCK', writes: true },
  ],
  ['SELECT 1', { kind: 'select', level: 'SHARED', reads: false, writes: false }],
]

describe('explainStatement', () => {
  it.each(POSTGRES)('postgres: %s', (sql, expected) => {
    check(explainStatement(sql, { dialect: 'postgres' }), expected)
  })
  it.each(MYSQL)('mysql: %s', (sql, expected) => {
    check(explainStatement(sql, { dialect: 'mysql' }), expected)
  })
  it.each(SQLITE)('sqlite: %s', (sql, expected) => {
    check(explainStatement(sql, { dialect: 'sqlite' }), expected)
  })

  it('names the source and the rule of each field', () => {
    const records = [...POSTGRES, ...MYSQL, ...SQLITE].map(([sql]) =>
      explainStatement(sql, { dialect: 'postgres' }),
    )
    for (const record of records) {
      for (const field of [
        record.locks,
        record.rewrite,
        record.reversible,
        record.dataLoss,
        record.nMinusOne,
      ]) {
        expect(field.source).toBe('rule')
        expect(field.rule).toMatch(/^[a-z_]+$/)
        expect(field.why.length).toBeGreaterThan(10)
      }
      for (const item of record.findings) expect(item.source).toBe('rule')
    }
  })

  it('is deterministic', () => {
    const sql = 'ALTER TABLE users ADD COLUMN a int, DROP COLUMN b'
    expect(explainStatement(sql, { dialect: 'postgres' })).toEqual(
      explainStatement(sql, { dialect: 'postgres' }),
    )
  })

  it('gives the worst value of each field for an ALTER TABLE with two actions', () => {
    check(
      explainStatement('ALTER TABLE users ADD COLUMN a int, DROP COLUMN b', {
        dialect: 'postgres',
      }),
      {
        kind: 'alter_table',
        table: 'users',
        ...AE,
        rewrite: false,
        reversible: false,
        risk: 'high',
        compatible: false,
      },
    )
    check(
      explainStatement('ALTER TABLE users VALIDATE CONSTRAINT a, ALTER COLUMN b TYPE text', {
        dialect: 'postgres',
      }),
      { kind: 'alter_table', ...AE, rewrite: 'unknown' },
    )
  })

  it('does not read a string or a comment as SQL', () => {
    check(
      explainStatement(
        "-- DROP TABLE users\nINSERT INTO notes (body) VALUES ('DROP TABLE users; --')",
        {
          dialect: 'postgres',
        },
      ),
      { kind: 'insert', table: 'notes' },
    )
  })

  it('knows the ledger guard of the compiler, and no other DO block', () => {
    const guard =
      'DO $bdm$ BEGIN IF NOT EXISTS (SELECT 1 FROM "benchdog_migrations" WHERE "id" = \'a\') THEN RAISE EXCEPTION \'Do not drop the old columns.\'; END IF; END $bdm$'
    check(explainStatement(guard, { dialect: 'postgres' }), {
      kind: 'ledger_guard',
      level: 'ACCESS SHARE',
      rewrite: false,
      risk: 'none',
      compatible: true,
    })
    const other = guard.replace('RAISE EXCEPTION', 'DELETE FROM users; RAISE EXCEPTION')
    check(explainStatement(other, { dialect: 'postgres' }), { kind: 'do_block', level: 'unknown' })
  })
})

describe('splitSql', () => {
  it('keeps a `;` in a string, a dollar-quoted body and a trigger body', () => {
    const text = `-- header
CREATE FUNCTION f() RETURNS trigger AS $x$ BEGIN NEW.a := 1; RETURN NEW; END $x$ LANGUAGE plpgsql;
INSERT INTO t (a) VALUES ('x;y');
CREATE TRIGGER t AFTER INSERT ON u FOR EACH ROW BEGIN UPDATE u SET a = 1; UPDATE u SET b = 2; END;
DROP TABLE t;`
    const parts = splitSql(text)
    expect(parts).toHaveLength(4)
    expect(parts[0]).toMatch(/^CREATE FUNCTION[\s\S]*plpgsql$/)
    expect(parts[2]).toMatch(/END$/)
    expect(parts[3]).toBe('DROP TABLE t')
  })
})

describe('a statement that looks safe and is not', () => {
  const records = (...sql: string[]): Explanation[] =>
    explainMigration(sql, { dialect: 'postgres' }).statements
  const codes = (record: Explanation | undefined): string[] =>
    (record?.findings ?? []).map(item => item.code)

  it.each(['generated', '"default"', '"serial"'])(
    'reads the options of a NOT NULL column with the name %s',
    name => {
      const [record] = records(`ALTER TABLE t ADD COLUMN ${name} boolean NOT NULL`)
      expect(codes(record)).toContain('not_null_no_default')
      expect(record!.nMinusOne.compatible).toBe(false)
      expect(record!.rewrite.value).toBe(false)
    },
  )

  it('finds the lasting table in a DROP TABLE with a temporary table', () => {
    const [, record] = records('CREATE TEMP TABLE tmp (a int)', 'DROP TABLE tmp, users')
    expect(record).toMatchObject({ kind: 'drop_table', table: 'users', dataLoss: { risk: 'high' } })
  })

  it('forgets a temporary table after its removal', () => {
    const temp = 'CREATE TEMP TABLE tmp (a int)'
    const table = 'CREATE TABLE tmp (a int)'
    const last = (...sql: string[]): string =>
      records(...sql, 'DROP TABLE tmp').at(-1)!.dataLoss.risk
    expect(last(temp, 'DROP TABLE tmp, users', table)).toBe('high')
    expect(last(temp, 'DROP TABLE users, pg_temp.tmp', table)).toBe('high')
    expect(last(temp, 'CREATE TEMP TABLE a (b int)', 'DROP TABLE a, tmp', table)).toBe('high')
    expect(last(temp, 'ALTER TABLE tmp RENAME TO old', table)).toBe('high')
    // This table is not the temporary table.
    expect(last(temp, 'DROP TABLE public.tmp, users')).toBe('none')
  })

  it('does not call a DROP TABLE safe when it cannot read each name', () => {
    const [, record] = records('CREATE TEMP TABLE tmp (a int)', 'DROP TABLE tmp, 2users')
    expect(record!.dataLoss.risk).toBe('unknown')
    expect(
      records('CREATE TEMP TABLE tmp (a int)', 'DROP TABLE tmp CASCADE')[1]!.dataLoss.risk,
    ).toBe('none')
  })

  it('does not read public.users as the temporary table users', () => {
    const temp = 'CREATE TEMP TABLE users (a int)'
    expect(records(temp, 'DROP TABLE public.users')[1]!.dataLoss.risk).toBe('high')
    expect(records(temp, 'DROP TABLE users')[1]!.dataLoss.risk).toBe('none')
    expect(records(temp, 'DROP TABLE pg_temp.users')[1]!.dataLoss.risk).toBe('none')
  })

  it('does not take a dropped CHECK as the proof of NOT NULL', () => {
    const check = 'ALTER TABLE t ADD CONSTRAINT c CHECK (a IS NOT NULL)'
    const set = 'ALTER TABLE t ALTER COLUMN a SET NOT NULL'
    expect(codes(records(check, set)[1])).toContain('not_null_scan_skipped')
    expect(codes(records(check, 'ALTER TABLE t DROP CONSTRAINT c', set)[2])).toContain(
      'not_null_full_scan',
    )
  })

  it('counts a REPLACE as a change of the rows that are there', () => {
    const last = (dialect: Dialect, ...sql: string[]): Explanation =>
      explainMigration(sql, { dialect }).statements.at(-1)!
    const changes = { kind: 'insert', table: 'users', dataLoss: { risk: 'unknown' } }
    expect(last('mysql', "REPLACE INTO users VALUES (1, 'a')")).toMatchObject(changes)
    expect(last('sqlite', 'INSERT OR REPLACE INTO users VALUES (1)')).toMatchObject(changes)
    expect(last('sqlite', 'insert or replace into users values (1)').reversible.value).toBe(false)
    const adds = { kind: 'insert', table: 'users', dataLoss: { risk: 'none' } }
    expect(last('sqlite', 'INSERT OR IGNORE INTO users VALUES (1)')).toMatchObject(adds)
    expect(last('mysql', "INSERT INTO users VALUES ('OR REPLACE')")).toMatchObject(adds)
    const temp = 'CREATE TEMPORARY TABLE users (a int)'
    expect(last('mysql', temp, 'REPLACE INTO users VALUES (1)')).toMatchObject(adds)
  })

  it.each<[Dialect, string]>([
    ['postgres', 'BEGIN'],
    ['postgres', 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY, NOT DEFERRABLE'],
    ['postgres', 'COMMIT AND NO CHAIN'],
    ['postgres', "COMMIT PREPARED 'users'"],
    ['postgres', 'ROLLBACK WORK TO SAVEPOINT "drop"'],
    ['postgres', 'RELEASE before_update'],
    ['mysql', 'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ WRITE'],
    ['mysql', 'COMMIT WORK AND CHAIN NO RELEASE'],
    ['mysql', 'SAVEPOINT `a b`'],
    ['sqlite', 'BEGIN IMMEDIATE TRANSACTION'],
    ['sqlite', 'END TRANSACTION'],
    ['sqlite', 'ROLLBACK TRANSACTION TO a'],
  ])('%s: reads `%s` as a statement of a transaction', (dialect, sql) => {
    const record = explainStatement(sql, { dialect })
    expect([record.kind, record.dataLoss.risk]).toEqual(['transaction', 'none'])
  })

  it.each<[Dialect, string]>([
    ['mysql', 'BEGIN NOT ATOMIC DROP TABLE users'],
    ['mysql', 'END // DROP TABLE users // DELIMITER'],
    ['mysql', 'END $$ DROP TABLE users $$ DELIMITER'],
    ['mysql', 'END // RENAME TABLE users TO old // DELIMITER'],
    ['mysql', 'ROLLBACK TO a DELETE FROM users'],
    ['postgres', 'BEGIN TRUNCATE users'],
    ['postgres', 'COMMIT DROP TABLE users'],
    ['sqlite', 'SAVEPOINT a DROP TABLE users'],
  ])('%s: does not read `%s` as a statement of a transaction', (dialect, sql) => {
    const record = explainStatement(sql, { dialect })
    expect([record.kind, record.dataLoss.risk]).toEqual(['unknown', 'unknown'])
  })

  it('does not take the WHERE of a subquery as the WHERE of the statement', () => {
    const all = 'UPDATE t SET a = (SELECT b FROM u WHERE u.id = t.id)'
    expect(codes(records(all)[0])).toContain('all_rows')
    expect(codes(records(`${all} WHERE a IS NULL`)[0])).not.toContain('all_rows')
  })
})

describe('the statements of a SQL file', () => {
  const kinds = (text: string, dialect: Dialect): string[] =>
    explainMigration(text, { dialect, migrator: 'sql' }).statements.map(record => record.kind)

  it('finds the statement after a string with an escaped quote', () => {
    const text = String.raw`INSERT INTO t VALUES ('it\'s'); DROP TABLE users; INSERT INTO t VALUES ('x');`
    expect(kinds(text, 'mysql')).toEqual(['insert', 'drop_table', 'insert'])
    expect(kinds(text.replaceAll("('it", "(E'it"), 'postgres')).toEqual([
      'insert',
      'drop_table',
      'insert',
    ])
  })

  it('finds the statement after a MySQL string in double quotes with an escaped quote', () => {
    const text = String.raw`INSERT INTO t VALUES ("it\"s"); DROP TABLE users; INSERT INTO t VALUES ("x");`
    expect(kinds(text, 'mysql')).toEqual(['insert', 'drop_table', 'insert'])
    const alter = String.raw`ALTER TABLE t ADD COLUMN a text DEFAULT ("\""), DROP COLUMN b, ADD COLUMN c text DEFAULT ("x")`
    const [record] = explainMigration(alter, { dialect: 'mysql', migrator: 'sql' }).statements
    expect(record).toMatchObject({ kind: 'alter_table', dataLoss: { risk: 'high' } })
    const name = String.raw`ALTER TABLE "a\" DROP COLUMN b; DROP TABLE "users";`
    expect(kinds(name, 'postgres')).toEqual(['drop_column', 'drop_table'])
    expect(kinds('DROP TABLE "users"', 'mysql')).toEqual(['drop_table'])
  })

  it('keeps a backslash as a character in a plain string of PostgreSQL', () => {
    const text = String.raw`INSERT INTO t VALUES ('C:\'); DROP TABLE users;`
    expect(kinds(text, 'postgres')).toEqual(['insert', 'drop_table'])
  })

  it('finds the statement after a MySQL comment with a quote', () => {
    expect(kinds("# don't wait\nDROP TABLE users;\nDROP TABLE a;", 'mysql')).toEqual([
      'drop_table',
      'drop_table',
    ])
  })

  it('reads each statement between two marks of the runner', () => {
    const text = `ALTER TABLE t ADD COLUMN a int;\nDROP TABLE users;\n${STATEMENT_BREAK}\nDROP TABLE b;\n`
    expect(kinds(text, 'postgres')).toEqual(['add_column', 'drop_table', 'drop_table'])
  })

  it('keeps a body whose tag has a digit', () => {
    const text =
      'CREATE FUNCTION f() RETURNS void AS $f1$ BEGIN DELETE FROM t; END $f1$ LANGUAGE plpgsql;'
    expect(kinds(text, 'postgres')).toEqual(['create_function'])
  })

  it('keeps a body with a CASE, and the body of a procedure', () => {
    const text = `CREATE TRIGGER t BEFORE INSERT ON u FOR EACH ROW BEGIN
  SET NEW.a = CASE WHEN NEW.b = 1 THEN 1 ELSE 2 END;
  IF NEW.a = 1 THEN DELETE FROM log; END IF;
END;
CREATE PROCEDURE p() BEGIN DELETE FROM log; END;
DROP TABLE users;`
    expect(kinds(text, 'mysql')).toEqual(['create_trigger', 'create_function', 'drop_table'])
  })

  it.each<[string, Dialect, string]>([
    [
      'a column of RETURNS TABLE',
      'postgres',
      'CREATE FUNCTION f() RETURNS TABLE (begin timestamptz, "end" timestamptz) LANGUAGE sql AS $$ SELECT a, b FROM t $$',
    ],
    [
      'a parameter',
      'postgres',
      'CREATE FUNCTION f(begin date) RETURNS date AS $$ SELECT $1 $$ LANGUAGE sql',
    ],
    [
      'a function',
      'postgres',
      'CREATE FUNCTION begin() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
    ],
    [
      'a column of a trigger',
      'postgres',
      'CREATE TRIGGER t AFTER UPDATE OF a, begin ON x FOR EACH ROW EXECUTE FUNCTION f()',
    ],
    ['a table', 'postgres', 'CREATE TRIGGER t AFTER INSERT ON begin EXECUTE FUNCTION f()'],
    [
      'a column of NEW',
      'mysql',
      'CREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW SET NEW.begin = 1',
    ],
    [
      'a column of NEW in a body',
      'mysql',
      'CREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW BEGIN SET NEW.begin = 1; SET NEW.end = 2; END',
    ],
    [
      'a column in a body',
      'sqlite',
      'CREATE TRIGGER t AFTER INSERT ON x BEGIN UPDATE y SET begin = 1, end = 2 WHERE begin > 3; DELETE FROM y WHERE end < begin; END',
    ],
  ])('finds the statement after a routine with the name begin for %s', (_name, dialect, sql) => {
    const { statements } = explainMigration(
      `${sql}; DROP TABLE users; CREATE TABLE a (b int); END;`,
      { dialect, migrator: 'sql' },
    )
    expect(statements[0]!.statement).toBe(sql)
    expect(statements.slice(1).map(record => record.kind)).toEqual([
      'drop_table',
      'create_table',
      'transaction',
    ])
    expect(statements[1]).toMatchObject({ table: 'users', dataLoss: { risk: 'high' } })
  })

  it('does not call the end of a MySQL script with a DELIMITER safe', () => {
    const text = `DELIMITER //
CREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW BEGIN SET NEW.a = 1; SET NEW.b = 2; END //
DROP TABLE users //
DELIMITER ;
DROP TABLE a;`
    for (const script of [text, text.replaceAll('//', '$$')]) {
      const { statements } = explainMigration(script, { dialect: 'mysql', migrator: 'sql' })
      const record = statements.find(item => item.statement.includes('DROP TABLE users'))
      expect(record?.dataLoss.risk).toBe('unknown')
      expect(statements.at(-1)).toMatchObject({ kind: 'drop_table', table: 'a' })
    }
  })

  it('keeps a body with blocks in it', () => {
    const text = `CREATE PROCEDURE p(IN begin int)BEGIN
  DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; END;
  outer: BEGIN
    CASE begin WHEN 1 THEN BEGIN END; ELSE BEGIN DELETE FROM a; END; END CASE;
  END outer;
  WHILE begin > 0 DO SET begin = begin - 1; END WHILE;
  IF begin = 0 THEN SELECT CASE WHEN 1 THEN 2 END; END IF;
END;
CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT 1; SELECT 2; END;
DROP TABLE users;`
    expect(kinds(text, 'mysql')).toEqual(['create_function', 'create_function', 'drop_table'])
    const when =
      'CREATE TRIGGER t AFTER INSERT ON x WHEN NOT EXISTS (SELECT 1 FROM y) BEGIN DELETE FROM a; DELETE FROM b; END;'
    expect(kinds(`${when} DROP TABLE users;`, 'sqlite')).toEqual(['create_trigger', 'drop_table'])
  })

  it('loses no statement when a body has no end', () => {
    const open = 'CREATE TRIGGER t AFTER INSERT ON x FOR EACH ROW BEGIN DELETE FROM a;'
    const closed = 'CREATE TRIGGER u AFTER INSERT ON x FOR EACH ROW BEGIN DELETE FROM b; END;'
    expect(kinds(`${open} DROP TABLE users;`, 'mysql')).toEqual(['create_trigger', 'drop_table'])
    expect(kinds(`${open} DROP TABLE users; ${closed} DROP TABLE c;`, 'mysql')).toEqual([
      'create_trigger',
      'drop_table',
      'create_trigger',
      'drop_table',
    ])
  })

  it('loses no statement when a string or a dollar-quoted body has no end', () => {
    for (const start of ["SELECT 'a", 'SELECT "a', 'SELECT `a', 'SELECT $a$ b'])
      expect(kinds(`${start}; DROP TABLE users;`, 'postgres')).toEqual(['select', 'drop_table'])
  })
})

describe('a migration file that a person wrote', () => {
  const kinds = (text: string, migrator: 'rails' | 'django' | 'kysely' | 'alembic'): string[] =>
    explainMigration(text, { dialect: 'postgres', migrator }).statements.map(record => record.kind)
  const django = (...operations: string[]): string[] =>
    kinds(
      `class Migration(migrations.Migration):\n    operations = [\n${operations.join(',\n')},\n    ]\n`,
      'django',
    )
  const rails = (...lines: string[]): string[] =>
    kinds(['  def up', ...lines.map(line => `    ${line}`), '  end'].join('\n'), 'rails')
  const kysely = (body: string): string[] =>
    kinds(`export async function up(trx: Kysely<unknown>) {\n${body}\n}\n`, 'kysely')

  it('reads a Django call with a quote or a parenthesis in a comment', () => {
    const sql = `migrations.RunSQL(  # don't lock :(
            "UPDATE t SET a = 1 WHERE b = 2")`
    expect(django(sql, 'migrations.RemoveField(model_name="t", name="a")')).toEqual([
      'update',
      'drop_column',
    ])
  })

  it('has a record for each Django operation that it does not know', () => {
    expect(
      django(
        'AddIndexConcurrently("t", models.Index(fields=["a"], name="i"))',
        'RunSQL("DROP TABLE t")',
        'drop_all()',
        '*more',
      ),
    ).toEqual(['unknown', 'drop_table', 'unknown', 'unknown'])
    expect(kinds('class Migration:\n    operations = make()\n', 'django')).toEqual(['unknown'])
    expect(
      kinds('    operations = [migrations.RunSQL("DROP TABLE t")] + more\n', 'django'),
    ).toEqual(['drop_table', 'unknown'])
  })

  it.each<[string, string, string[]]>([
    [
      'a += in an if',
      `operations = [migrations.AddField(model_name="t", name="a", field=models.TextField(null=True))]
    if settings.CLEAN:
        operations += [migrations.RunSQL("DROP TABLE users")]`,
      ['add_column', 'drop_table'],
    ],
    [
      'an append, an insert and an extend',
      `operations = []
    operations.append(migrations.RemoveField(model_name="t", name="a"))
    operations.insert(0, RunSQL("DROP TABLE a"))
    operations.extend([RunSQL("DROP TABLE b"), own()])
    operations.extend(more)
    operations.append(own)`,
      ['drop_column', 'drop_table', 'drop_table', 'unknown', 'unknown', 'unknown'],
    ],
    [
      'an if and an else',
      `if settings.CLEAN:
        operations = [RunSQL("DROP TABLE a")]
    else:
        operations: list[Operation] = [RunSQL("DROP TABLE b")]`,
      ['drop_table', 'drop_table'],
    ],
    [
      'a sum of lists',
      `operations = [
        RunSQL("DROP TABLE a"),
    ] + [
        RunSQL("DROP TABLE b"),
    ] + more
    operations = operations + [RunSQL("DROP TABLE c")]`,
      ['drop_table', 'drop_table', 'unknown', 'drop_table'],
    ],
    [
      'a choice of lists',
      `operations = [RunSQL("DROP TABLE a")] if CLEAN else [migrations.RunSQL("DROP TABLE b")]`,
      ['drop_table', 'unknown', 'drop_table'],
    ],
    [
      'a tuple and a slice',
      `operations = (migrations.RunSQL("DROP TABLE a"),)
    operations[0:0] = [RunSQL("DROP TABLE b")]`,
      ['unknown', 'drop_table', 'drop_table'],
    ],
    [
      'a call in a different call',
      `operations = [own(migrations.RunSQL("DROP TABLE a")), *[migrations.RunSQL("DROP TABLE b")]]`,
      ['unknown', 'drop_table', 'unknown', 'drop_table'],
    ],
    [
      'a list after the class and a list before it',
      `operations = OPERATIONS

OPERATIONS = [migrations.RunSQL("DROP TABLE a")]
Migration.operations += [RunSQL("DROP TABLE b")]`,
      ['unknown', 'drop_table', 'drop_table'],
    ],
  ])('has a record for each Django operation in %s', (_name, body, expected) => {
    expect(kinds(`class Migration(migrations.Migration):\n    ${body}\n`, 'django')).toEqual(
      expected,
    )
  })

  it('has no record for a Django operation that is only a name or a text', () => {
    const text = `"""Use migrations.RunSQL("DROP TABLE a") and operations.append(x)."""
from django.db.migrations.operations import RunSQL
from django.contrib.postgres.operations import (
    AddIndexConcurrently,
)

class Migration(migrations.Migration):
    operations = [migrations.RunSQL("SELECT 1", migrations.RunSQL.noop)]
    for operation in operations:
        operation.atomic = False
    assert len(operations) == 1 and operations == list(operations)
`
    expect(kinds(text, 'django')).toEqual(['select'])
  })

  it('reads the database operations of SeparateDatabaseAndState', () => {
    const drop = 'migrations.RunSQL("DROP TABLE t")'
    expect(django(`migrations.SeparateDatabaseAndState([${drop}, own()], [])`)).toEqual([
      'drop_table',
      'unknown',
    ])
    expect(django(`migrations.SeparateDatabaseAndState(state_operations=[${drop}])`)).toEqual([])
    expect(django(`migrations.SeparateDatabaseAndState(None, [${drop}])`)).toEqual([])
    expect(django('migrations.SeparateDatabaseAndState(DATABASE, STATE)')).toEqual(['unknown'])
    expect(django('migrations.SeparateDatabaseAndState(**OPERATIONS)')).toEqual(['unknown'])
  })

  it('has a record when a call has no end', () => {
    expect(kinds('migrations.RunSQL("DROP TABLE t"', 'django')).toEqual(['unknown'])
    const alembic = 'def upgrade() -> None:\n    op.execute("DROP TABLE t"'
    expect(kinds(alembic, 'alembic')).toEqual(['unknown'])
  })

  it('joins two strings of Python that have only a space between them', () => {
    const result = explainMigration(
      'def upgrade() -> None:\n    op.execute("ALTER TABLE t ADD COLUMN a int "\n        "NOT NULL")\n',
      { dialect: 'postgres' },
    )
    expect(result.statements).toHaveLength(1)
    expect(result.statements[0]!.nMinusOne.compatible).toBe(false)
  })

  it('finds a Kysely call on a variable with another name', () => {
    expect(kysely("  await trx.schema.dropTable('users').execute()")).toEqual(['unknown'])
    expect(kysely("  await trx.withSchema('a').schema.dropTable('b').execute()")).toEqual([
      'unknown',
    ])
    expect(kysely("  await trx.deleteFrom('users').execute()")).toEqual(['unknown'])
    expect(kysely('  await sql<number>`DELETE FROM users`.execute(trx)')).toEqual(['unknown'])
    expect(kysely("  // don't ask (\n  await sql.raw('DROP TABLE t').execute(trx)")).toEqual([
      'drop_table',
    ])
  })

  it('does not guess for a Rails call that also changes data', () => {
    expect(rails('create_table :users, force: :cascade do |t|', 'end')).toEqual(['unknown'])
    expect(rails('create_table :users do |t|', 'end')).toEqual(['create_table'])
    expect(rails('change_column_null :users, :a, false, 0')).toEqual(['unknown'])
    expect(rails('change_column_null :users, :a, false')).toEqual(['set_not_null'])
  })

  it.each([
    'force: true',
    ':force => true',
    ':force=>:cascade',
    '"force" => true',
    "'force': true",
    '{ force: true }',
    '**options',
    'options',
  ])('does not guess for create_table with %s', options => {
    expect(rails(`create_table :users, ${options} do |t|`, 'end')).toEqual(['unknown'])
    expect(rails(`create_table(:users, id: false, ${options}) do |t|`, 'end')).toEqual(['unknown'])
    expect(rails(`create_table :users, ${options}`)).toEqual(['unknown'])
  })

  it('reads the options of a Rails call in each form of a hash', () => {
    const [old, text, unread, usual, modifier] = explainMigration(
      `  def up
    add_column :users, :a, :string, :null => false
    add_column :users, :b, :string, "null" => false, 'default' => "x"
    add_column :users, :c, :string, **options
    add_column :users, :d, :string, limit: 8, comment: "null: false"
    add_column :users, :e, :string, null: false if old
  end`,
      { dialect: 'postgres', migrator: 'rails' },
    ).statements
    expect(old!.nMinusOne.compatible).toBe(false)
    expect(old!.findings.map(item => item.code)).toContain('not_null_no_default')
    expect(text!.sql).toBe(`ALTER TABLE "users" ADD COLUMN "b" string NOT NULL DEFAULT 'x'`)
    expect(unread!.kind).toBe('unknown')
    expect(usual!.nMinusOne.compatible).toBe(true)
    expect(modifier!.kind).toBe('unknown')
  })

  it.each([
    'add_column :a, :b, :string, null: true; drop_table :users',
    'add_column(:a, :b, :string); drop_table(:users)',
    'execute "SELECT 1"; drop_table :users',
    'create_table :a, id: false do |t| t.integer :b; end; drop_table :users',
    'add_column :a, :b, :string, null: false;',
  ])('does not guess for more than one call on a line: %s', line => {
    expect(rails(line)).toEqual(['unknown'])
  })

  it('reads a `;` in a string or in a comment of a Rails line', () => {
    expect(rails('execute "DROP TABLE a; DROP TABLE b;"')).toEqual(['drop_table', 'drop_table'])
    expect(rails("add_column :a, :b, :string, comment: 'x; y'")).toEqual(['add_column'])
    expect(rails('# first; then', 'drop_table :users')).toEqual(['drop_table'])
    expect(rails('create_table :a do |t|', '  t.string :b; t.string :c', 'end')).toEqual([
      'create_table',
    ])
  })

  it('does not guess for a Rails call that goes on after its line', () => {
    expect(rails('create_table :users,', '  force: true do |t|', 'end')[0]).toBe('unknown')
    expect(rails('add_column :users, :a, :string,', '  null: false')[0]).toBe('unknown')
  })

  it('has a record when a Rails block has no end', () => {
    expect(rails('create_table :a do |t|', '  t.string :b', 'drop_table :users')).toEqual([
      'unknown',
      'unknown',
      'drop_table',
    ])
    const down = ['reversible do |dir|', '  dir.down do drop_table :a end']
    expect(rails(...down, '  dir.up do', '    drop_table :users', '  end', 'end')).toEqual([
      'unknown',
      'drop_table',
    ])
  })

  it('has a record for each line after a Rails block whose end has a different indent', () => {
    const good = ['create_table :d do |t|', '  t.string :b', 'end']
    for (const end of ['  end', '    end', ' end']) {
      const bad = ['create_table :c do |t|', '  t.string :b', end]
      expect(rails(...bad, 'drop_table :users', ...good)).toEqual([
        'unknown',
        'unknown',
        'drop_table',
        'create_table',
      ])
      const down = ['reversible do |dir|', '  dir.down do', '    drop_table :c', `  ${end}`]
      const up = ['  dir.up do', '    drop_table :users', '  end', '  dir.down do', '  end', 'end']
      expect(rails(...down, ...up).slice(-1)).toEqual(['drop_table'])
      expect(rails(...down, ...up)[0]).toBe('unknown')
    }
  })

  it('finds the end of a Rails block after a comment or a heredoc with a small indent', () => {
    expect(
      rails(
        'create_table :a do |t|',
        '  t.string :b',
        '',
        '#  t.string :c',
        'end # a',
        'drop_table :users',
      ),
    ).toEqual(['create_table', 'drop_table'])
    const text = `  def change
    reversible do |dir|
      dir.down do
        # It was: execute <<-TEXT
        execute <<-SQL
DROP TABLE a;
        SQL
      end
      dir.up do
        execute "DROP TABLE users"
        execute <<-TEXT
          SELECT 1
        TEXT
      end
    end
  end`
    expect(kinds(text, 'rails')).toEqual(['drop_table', 'select'])
  })

  it.each([
    'def up; drop_table :users; end',
    'def self.up; drop_table :users; end',
    'def change = remove_column(:users, :email, :string)',
    'def up() = drop_table(:users)',
    'def up() drop_table :users end',
    'define_method(:up) do\n    drop_table :users\n  end',
    'def down\n    create_table :users\n  end',
    '',
  ])('has one unknown record for a Rails file with the step `%s`', step => {
    const text = `class A < ActiveRecord::Migration[7.1]\n  ${step}\nend\n`
    const { statements } = explainMigration(text, { dialect: 'postgres' })
    expect(statements.map(record => record.kind)).toEqual(['unknown'])
    expect(statements[0]!.dataLoss.risk).toBe('unknown')
  })

  it('reads the lines after a Rails method that starts on its first line', () => {
    expect(kinds('  def up; drop_table :a\n    drop_table :b\n  end', 'rails')).toEqual([
      'unknown',
      'drop_table',
    ])
    expect(kinds('  def up() # the new table\n    drop_table :b\n  end', 'rails')).toEqual([
      'drop_table',
    ])
    expect(kinds('  def change\n  end\n', 'rails')).toEqual([])
  })

  it.each([
    '@property\n    def operations(self):\n        return [RunSQL("DROP TABLE users")]',
    'dependencies = []\nsetattr(Migration, "operations", [RunSQL("DROP TABLE users")])',
    'dependencies = []',
  ])('has one unknown record for a Django file with no list `operations`: %s', body => {
    const text = `from django.db.migrations import Migration, RunSQL\nclass A(Migration):\n    ${body}\n`
    expect(kinds(text, 'django')).toEqual(['unknown'])
  })

  it('has an unknown record next to the operations that a Django file has in other code', () => {
    const text = `class A(migrations.Migration):
    @property
    def operations(self):
        return [RunSQL("DROP TABLE users"), migrations.RunSQL("SELECT 1")]
`
    expect(kinds(text, 'django')).toEqual(['select', 'unknown'])
    expect(django()).toEqual([])
  })

  it.each([
    ['op.get_bind().execute(sa.text("DROP TABLE users"))', 'unknown'],
    ['op.get_bind().exec_driver_sql("DROP TABLE users")', 'drop_table'],
    ['op.get_bind()\\\n        .execute("DROP TABLE users")', 'drop_table'],
    ['conn.execution_options(a=1).execute("DROP TABLE users")', 'drop_table'],
    ['binds[0].execute("DROP TABLE users")', 'drop_table'],
    ['users.drop(op.get_bind())', 'unknown'],
    ['meta.tables["users"].drop(op.get_bind())', 'unknown'],
    ['Base.metadata.drop_all(op.get_bind())', 'unknown'],
  ])('has a record for the Alembic call `%s` after a known one', (call, kind) => {
    const text = `def upgrade():\n    op.execute("SELECT 1")\n    ${call}\n    op.execute("SELECT 2")\n`
    const { statements } = explainMigration(text, { dialect: 'postgres', migrator: 'alembic' })
    expect(statements.map(record => record.kind)).toEqual(['select', kind, 'select'])
    expect(statements[1]!.dataLoss.risk).not.toBe('none')
  })

  it('keeps the text of the receiver of an Alembic call', () => {
    const calls = [
      'op.get_bind().execute(sa.text("DROP TABLE users"))',
      'meta.tables["users"].drop(op.get_bind())',
      'Users.metadata.drop_all(bind)',
    ]
    const text = `def upgrade():\n${calls.map(call => `    ${call}\n`).join('')}`
    const { statements } = explainMigration(text, { dialect: 'postgres', migrator: 'alembic' })
    expect(statements.map(record => record.statement)).toEqual(calls)
  })

  it('has a record for executeQuery of Kysely after a known call', () => {
    const known = "  await sql.raw('SELECT 1').execute(trx)\n"
    const query = "CompiledQuery.raw('DROP TABLE users')"
    expect(kysely(`${known}  await trx.executeQuery(${query})`)).toEqual(['select', 'unknown'])
    expect(kysely(`${known}  await trx.executeQuery<User>(${query})`)).toEqual([
      'select',
      'unknown',
    ])
    expect(kysely(`${known}  await trx.withSchema('a').executeQuery(query)`)).toEqual([
      'select',
      'unknown',
    ])
    expect(kysely(`${known}  await db!.executeQuery(sql.join(parts).compile(db))`)).toEqual([
      'select',
      'unknown',
    ])
    // The explainer reads the SQL of the text in it, as before.
    const raw = "trx.executeQuery(sql.raw('DROP TABLE users').compile(trx))"
    expect(kysely(`${known}  await ${raw}`)).toEqual(['select', 'drop_table'])
  })

  it.each(["db.schema.alterTable('users').dropColumn", 'db.schema.dropTable'])(
    'does not read an argument of %s on its own line as SQL',
    call => {
      for (const name of ['end', 'begin', 'commit', 'rollback', 'select', 'email']) {
        const text = `export async function up(db: Kysely<unknown>) {
  await sql.raw('SELECT 1').execute(db)
  await ${call}(
    '${name}',
  ).execute()
}
`
        const { statements } = explainMigration(text, { dialect: 'postgres', migrator: 'kysely' })
        expect(statements.map(record => record.kind)).toEqual(['select', 'unknown'])
        expect(statements[1]).toMatchObject({
          statement: `${call}( '${name}', )`,
          dataLoss: { risk: 'unknown' },
        })
      }
    },
  )

  it('finds a sql.raw of Kysely with a type, and one on two lines', () => {
    expect(kysely("  await sql.raw<unknown>('DROP TABLE users').execute(trx)")).toEqual([
      'drop_table',
    ])
    expect(
      kysely("  await sql.raw('SELECT 1').execute(trx)\n  await sql\n    .raw('DROP TABLE a')"),
    ).toEqual(['select', 'drop_table'])
  })

  it('has one unknown record for an up step that it cannot read', () => {
    expect(kysely('  await dropUsers(trx)')).toEqual(['unknown'])
    expect(kinds('def upgrade() -> None:\n    drop_users()\n', 'alembic')).toEqual(['unknown'])
    expect(kysely('')).toEqual([])
    const nothing = 'def upgrade() -> None:\n    """Joins two heads."""\n    pass\n\n\n'
    expect(kinds(`${nothing}def downgrade() -> None:\n    pass\n`, 'alembic')).toEqual([])
    expect(kinds('def upgrade():\n    pass\n', 'alembic')).toEqual([])
  })

  it('does not guess for a Rails heredoc with an interpolation', () => {
    const body = ['  DROP TABLE a', '  #{suffix}', 'SQL']
    expect(rails('execute <<~SQL', ...body)).toEqual(['unknown'])
    expect(rails("execute <<~'SQL'", '  DROP TABLE a', 'SQL')).toEqual(['drop_table'])
  })

  it('reads the class method of an old Rails migration', () => {
    expect(kinds('  def self.up\n    drop_table :users\n  end', 'rails')).toEqual(['drop_table'])
  })
})

describe('explainMigration', () => {
  const kinds = (text: string, dialect: 'postgres' | 'mysql' | 'sqlite' = 'postgres'): string[] =>
    explainMigration(text, { dialect }).statements.map(record => record.kind)

  const CONTRACT = [
    'ledger_guard',
    'drop_trigger',
    'drop_function',
    'add_constraint',
    'validate_constraint',
    'set_not_null',
    'drop_constraint',
    'drop_column',
  ]

  it.each([
    [
      'sql',
      'sql_normalize_email/expected/db/migrations/20261212070001_benchdog_sql_normalize_email_contract.sql',
    ],
    [
      'sql',
      'prisma_normalize_email/expected/prisma/migrations/20261212070001_benchdog_prisma_normalize_email_contract/migration.sql',
    ],
    [
      'alembic',
      'alembic_normalize_email/expected/alembic/versions/20261212070001_benchdog_alembic_normalize_email_contract.py',
    ],
  ])('reads the %s contract migration of the compiler', (format, path) => {
    const result = explainMigration(vector(path), { dialect: 'postgres' })
    expect(result.format).toBe(format)
    expect(result.statements.map(record => record.kind)).toEqual(CONTRACT)
    expect(result.statements.every(record => record.kind !== 'unknown')).toBe(true)
  })

  it('reads the up step of a Kysely migration, not the down step', () => {
    const path =
      'kysely_normalize_email/expected/migrations/20261212070000_benchdog_kysely_normalize_email_expand.ts'
    const text = vector(path)
    const dialect = /`users`/.test(text) ? 'mysql' : 'postgres'
    const result = explainMigration(text, { dialect })
    expect(result.format).toBe('kysely')
    expect(result.statements[0]).toMatchObject({ kind: 'add_column', table: 'users' })
    expect(result.statements.map(record => record.kind)).not.toContain('drop_column')
  })

  it('maps the DSL calls of a Rails migration that the compiler writes', () => {
    const expand = explainMigration(
      vector(
        'trigger_normalize_email/expected/db/migrate/20261212070000_benchdog_trigger_normalize_email_expand.rb',
      ),
      { dialect: 'postgres' },
    )
    expect(expand.format).toBe('rails')
    // The down block of `reversible` is not a part of the up direction.
    expect(expand.statements.map(record => record.kind)).toEqual([
      'add_column',
      'create_function',
      'create_trigger',
    ])
    expect(expand.statements[0]).toMatchObject({
      statement: expect.stringMatching(/^add_column :users, :email_normalized/),
      sql: expect.stringMatching(/^ALTER TABLE "users" ADD COLUMN "email_normalized" string/),
    })
    const contract = explainMigration(
      vector(
        'normalize_email/expected/db/migrate/20261212070001_benchdog_normalize_email_contract.rb',
      ),
      { dialect: 'postgres' },
    )
    expect(contract.statements.map(record => record.kind)).toEqual([
      'ledger_guard',
      'add_constraint',
      'validate_constraint',
      'set_not_null',
      'drop_constraint',
      'drop_column',
      'ledger_update',
    ])
    // The CHECK that is valid proves NOT NULL: no scan under the strong lock.
    const notNull = contract.statements[3]!
    expect(notNull.findings.map(item => item.code)).toContain('not_null_scan_skipped')
    expect(contract.findings).toEqual([])
  })

  it('reads create_table and drop_table of a Rails table rewrite', () => {
    expect(
      kinds(
        vector(
          'rewrite_customers/expected/db/migrate/20261212070000_benchdog_rewrite_customers_expand.rb',
        ),
      ),
    ).toEqual(['create_table'])
    expect(
      kinds(
        vector(
          'rewrite_customers/expected/db/migrate/20261212070001_benchdog_rewrite_customers_contract.rb',
        ),
      ),
    ).toContain('drop_table')
  })

  it('gives unknown for a Rails call that it does not map, and adds the lint findings', () => {
    const text = `class Change < ActiveRecord::Migration[7.1]
  def up
    add_column :users, :score, :integer, null: false, default: 0
    add_index :users, :score
    execute "UPDATE users SET score = #{1 + 1}"
    User.update_all(score: 1)
    remove_column :users, :legacy
  end

  def down
    drop_table :users
  end
end
`
    const result = explainMigration(text, { dialect: 'postgres' })
    expect(result.statements.map(record => record.kind)).toEqual([
      'add_column',
      'unknown',
      'unknown',
      'unknown',
      'drop_column',
    ])
    expect(result.statements[0]!.nMinusOne.compatible).toBe(true)
    expect(result.findings.map(item => [item.code, item.source])).toEqual([
      ['mixed_ddl_data', 'lint'],
      ['destructive_pre_deploy', 'lint'],
    ])
  })

  it('maps the operations of a Django migration that the compiler writes', () => {
    const contract = explainMigration(
      vector(
        'django_trigger_normalize_email/expected/apps/accounts/migrations/0005_benchdog_django_trigger_normalize_email_contract.py',
      ),
      { dialect: 'postgres' },
    )
    expect(contract.format).toBe('django')
    // The state operations of SeparateDatabaseAndState do not change the database.
    expect(contract.statements.map(record => record.kind)).toEqual([...CONTRACT, 'ledger_update'])
  })

  it('knows that a Django default is not in the database', () => {
    const text = `from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = []
    operations = [
        migrations.AddField(model_name="user", name="score", field=models.IntegerField(default=0)),
        migrations.AddField(model_name="user", name="nick", field=models.CharField(max_length=40, null=True)),
        migrations.AlterField(model_name="user", name="nick", field=models.CharField(max_length=80)),
        migrations.RunPython(fill_scores),
        migrations.RunSQL(f"UPDATE {table} SET a = 1"),
        migrations.RunSQL("UPDATE accounts_user SET a = 1; DELETE FROM accounts_user WHERE a = 2"),
    ]
`
    const result = explainMigration(text, { dialect: 'postgres' })
    expect(result.statements.map(record => record.kind)).toEqual([
      'add_column',
      'add_column',
      'unknown',
      'unknown',
      'unknown',
      'update',
      'delete',
    ])
    expect(result.statements[0]!.nMinusOne).toMatchObject({
      compatible: false,
      rule: 'django_default_not_in_database',
    })
    expect(result.statements[1]!.nMinusOne.compatible).toBe(true)
    expect(result.findings.map(item => item.source)).toContain('lint')
  })

  it('reads the temporary guard table of MySQL and SQLite as the ledger guard', () => {
    const plan = vector('sql_sqlite_normalize_email/plan.yaml')
    const compiled = compilePlan(plan, { contract: true, now: new Date(0) })
    if (!compiled.ok) throw new Error('The vector plan must compile.')
    const statements = contractSql(
      compiled.plan,
      compiled.manifest.planHash,
      'sqlite',
      compiled.manifest.triggers,
    )
    const result = explainMigration(statements, { dialect: 'sqlite' })
    expect(result.format).toBe('statements')
    const guard = result.statements.filter(record => record.kind === 'ledger_guard')
    expect(guard.length).toBeGreaterThanOrEqual(3)
    expect(guard.every(record => record.dataLoss.risk === 'none')).toBe(true)
    expect(result.statements.at(-1)).toMatchObject({ kind: 'drop_column', table: 'users' })
  })

  it('has a record with no unknown kind for each statement that the compiler writes', () => {
    for (const name of [
      'sql_normalize_email',
      'sql_move_email',
      'sql_rewrite_customers',
      'sql_mysql_normalize_email',
      'sql_mysql_rewrite_customers',
      'sql_sqlite_normalize_email',
      'sql_sqlite_move_email',
    ]) {
      const compiled = compilePlan(vector(`${name}/plan.yaml`), {
        contract: true,
        now: new Date(0),
      })
      if (!compiled.ok) throw new Error(`The plan ${name} must compile.`)
      const dialect = compiled.plan.adapter.store as 'postgres' | 'mysql' | 'sqlite'
      const { up, down } = expandSql(compiled.plan, dialect, compiled.manifest.triggers)
      const contract = contractSql(
        compiled.plan,
        compiled.manifest.planHash,
        dialect,
        compiled.manifest.triggers,
      )
      for (const statements of [up, down, contract]) {
        const result = explainMigration(statements, { dialect })
        expect(
          result.statements.map(record => [name, record.statement.slice(0, 40), record.kind]),
        ).not.toContainEqual([name, expect.anything(), 'unknown'])
      }
    }
  })
})
