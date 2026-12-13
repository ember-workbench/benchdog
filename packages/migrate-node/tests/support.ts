import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

import type { Actor } from '@benchdog-ts/migrate'
import { compilePlan, initFiles } from '@benchdog-ts/migrate/compiler'
import type { Manifest } from '@benchdog-ts/migrate/compiler'
import pg from 'pg'
import { expect } from 'vitest'

import {
  Refused,
  Runtime,
  mysqlExecutor,
  pgExecutor,
  runCli,
  runSqlMigrations,
  sqliteExecutor,
} from '../src/index.js'
import type { Executor, RuntimeOptions } from '../src/index.js'

/**
 * The runtime tests run on SQLite each time. They run on PostgreSQL when
 * BENCHDOG_TEST_POSTGRES_URL is set, and on MySQL when BENCHDOG_TEST_MYSQL_URL is set. They
 * run the files that the compiler writes, so they test the compiler output too.
 */
export type Engine = 'sqlite' | 'postgres' | 'mysql'

const POSTGRES_URL = process.env.BENCHDOG_TEST_POSTGRES_URL ?? ''
const MYSQL_URL = process.env.BENCHDOG_TEST_MYSQL_URL ?? ''

export const ENGINES: { engine: Engine; skip: boolean }[] = [
  { engine: 'sqlite', skip: false },
  { engine: 'postgres', skip: POSTGRES_URL === '' },
  { engine: 'mysql', skip: MYSQL_URL === '' },
]

export const VECTORS = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../spec/vectors/migrate/compile',
)
export const SCHEMA_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../spec/schema/migrate',
)

export const NOW = new Date('2026-12-12T07:00:00Z')
export const ana: Actor = { kind: 'person', id: 'ana' }

/** A database for one test, with the tables `users` and `customers` and the ledger. */
export interface TestDb {
  engine: Engine
  executor: Executor
  /** The directory of the SQL migrations of this test. */
  dir: string
  /** Runs a statement with no parameters and gives its rows. */
  sql(text: string): Promise<Record<string, unknown>[]>
  columnExists(table: string, column: string): Promise<boolean>
  close(): Promise<void>
}

const SERIAL: Record<Engine, string> = {
  sqlite: 'integer PRIMARY KEY AUTOINCREMENT',
  postgres: 'serial PRIMARY KEY',
  mysql: 'int NOT NULL AUTO_INCREMENT PRIMARY KEY',
}

/**
 * Opens a database. On PostgreSQL, the tables are in a schema of their own: the tests do not
 * change the other schemas. `name` makes the schema of one test file.
 */
export async function openDb(engine: Engine, name: string): Promise<TestDb> {
  const dir = mkdtempSync(join(tmpdir(), 'benchdog-migrate-node-'))
  let executor: Executor
  let end: () => Promise<void>
  if (engine === 'sqlite') {
    const db = new DatabaseSync(':memory:')
    executor = sqliteExecutor(db)
    end = () => Promise.resolve(db.close())
  } else if (engine === 'postgres') {
    const schema = `benchdog_migrate_nodespec_${name}`
    const admin = new pg.Client({ connectionString: POSTGRES_URL })
    await admin.connect()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.query(`CREATE SCHEMA ${schema}`)
    await admin.end()
    const pool = new pg.Pool({
      connectionString: POSTGRES_URL,
      options: `-c search_path=${schema}`,
      max: 4,
    })
    executor = pgExecutor(pool)
    end = async () => {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      await pool.end()
    }
  } else {
    // No MySQL server is in the workspace. This branch runs only with BENCHDOG_TEST_MYSQL_URL.
    const mysql = await import('mysql2/promise')
    const pool = mysql.createPool(MYSQL_URL)
    executor = mysqlExecutor(pool)
    for (const table of [
      'users',
      'customers',
      'profiles',
      'clients',
      'sessions',
      'bdm_outbox_redis_mysql_sessions',
      'benchdog_sql_migrations',
      'benchdog_migrations',
      'benchdog_migration_jobs',
      'benchdog_migration_checks',
      'benchdog_migration_counters',
      'benchdog_migration_writers',
      'benchdog_migration_events',
      'benchdog_migration_tombstones',
    ]) {
      await executor.query(`DROP TABLE IF EXISTS ${table}`)
    }
    end = () => pool.end()
  }
  await executor.query(`CREATE TABLE users (id ${SERIAL[engine]}, email varchar(255))`)
  await executor.query(`CREATE TABLE customers (id ${SERIAL[engine]}, name text)`)
  for (const file of initFiles({ migrator: 'sql', store: engine, now: new Date(0), dir: '.' })) {
    writeFileSync(join(dir, file.path), file.content)
  }
  await runSqlMigrations(executor, dir, { phase: 'pre' })
  const db: TestDb = {
    engine,
    executor,
    dir,
    sql: async text => (await executor.query(text)).rows,
    columnExists: async (table, column) => {
      const runtime = new Runtime({ executor })
      return runtime.db.columnExists(table, column)
    },
    close: async () => {
      await end()
      rmSync(dir, { recursive: true, force: true })
    },
  }
  return db
}

export interface Compiled {
  manifest: Manifest
  /** The version of the expand migration and of the contract migration. */
  expand: string
  contract: string
}

/**
 * Compiles a golden plan for an engine with the `sql` migrator, and writes its migrations to
 * the directory of the test. `edit` changes the text of the plan.
 */
export function compile(
  db: TestDb,
  plan: string,
  changes: { id?: string; edit?: (text: string) => string; manifest?: Partial<Manifest> } = {},
): Compiled {
  let text = readFileSync(join(VECTORS, plan, 'plan.yaml'), 'utf8')
  text = text.replace(/adapter: \{[^}]*\}/, `adapter: { migrator: sql, store: ${db.engine} }`)
  if (changes.id) text = text.replace(/^id: .*$/m, `id: ${changes.id}`)
  if (changes.edit) text = changes.edit(text)
  const result = compilePlan(text, { now: NOW, contract: true, dir: '.' })
  if (!result.ok) throw new Error(JSON.stringify(result.problems))
  for (const file of result.files) {
    const path = join(db.dir, file.path)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, file.content)
  }
  const manifest = { ...result.manifest }
  for (const [key, value] of Object.entries(changes.manifest ?? {})) {
    const current = manifest[key as keyof Manifest]
    Object.assign(manifest, {
      [key]:
        current !== null && typeof current === 'object' && !Array.isArray(current)
          ? { ...current, ...(value as object) }
          : value,
    })
  }
  return {
    manifest,
    expand: result.manifest.migrations.expand!.version,
    contract: result.manifest.migrations.contract!.version,
  }
}

/** A runtime with a clock that the test moves, no phase cache and the build `b1`. */
export function makeRuntime(
  db: TestDb,
  manifest: Manifest,
  offset: { ms: number } = { ms: 0 },
  options: Partial<RuntimeOptions> = {},
): Runtime {
  return new Runtime({
    executor: db.executor,
    manifests: [manifest],
    cacheTtl: 0,
    build: 'b1',
    clock: () => new Date(Date.now() + offset.ms),
    ...options,
  })
}

export async function cli(runtime: Runtime, ...args: string[]): Promise<[number, string]> {
  const lines: string[] = []
  const code = await runCli(args, { runtime, out: line => lines.push(line), env: {} })
  return [code, lines.map(line => `${line}\n`).join('')]
}

/** Checks that an action is refused with a code, and with the closed gates. */
export async function refused(
  code: string,
  action: () => Promise<unknown>,
  missing?: string[],
): Promise<void> {
  const error = await action().then(
    () => new Error('The action was not refused.'),
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(Refused)
  expect((error as Refused).code).toBe(code)
  if (missing) expect((error as Refused).missing).toEqual(expect.arrayContaining(missing))
}

export async function phaseOf(runtime: Runtime, id: string): Promise<[string, string]> {
  const row = await runtime.ledger.find(id)
  return [row!.phase, row!.status]
}

export const noSleep = { sleep: (): void => undefined }

/** The golden plan of a shape for an engine: `sql_move_email`, `sql_sqlite_move_email`. */
export const planOf = (engine: Engine, prefix: string, name: string): string =>
  engine === 'postgres' ? `${prefix}_${name}` : `${prefix}_${engine}_${name}`

/** From planned to dual_writing: the expand migration, then a live writer. */
export async function toDualWriting(db: TestDb, runtime: Runtime, id: string): Promise<void> {
  const control = runtime.control(id)
  await control.register(ana)
  await refused('gate_failed', () => control.advance({ actor: ana }), ['expand_applied'])
  await runSqlMigrations(db.executor, db.dir, { phase: 'pre' })
  await control.advance({ actor: ana })
  runtime.declareDualWrite(id)
  await runtime.heartbeat()
  await control.advance({ actor: ana })
}

/** From dual_writing to cut_over: the backfill, the checks, the ramp and the approval. */
export async function toCutOver(runtime: Runtime, id: string): Promise<void> {
  const control = runtime.control(id)
  await control.advance({ actor: ana })
  expect(await runtime.backfillRunner(id, noSleep).run()).toBe('done')
  await control.advance({ actor: ana })
  const checks = await runtime.verifier(id).run()
  expect(checks.map(check => [check.name ?? check.kind, check.mismatches])).toEqual(
    checks.map(check => [check.name ?? check.kind, 0]),
  )
  await control.advance({ actor: ana })
  await control.ramp(100, { actor: ana })
  await control.advance({ actor: ana, approval: 'ben' })
}

/** The forward hook of the split_customer_name plan. */
export function splitName(row: Record<string, unknown>): Record<string, unknown> {
  const text = String(row.name ?? '').trim()
  const at = text.indexOf(' ')
  if (text === '') return { first_name: null, last_name: null }
  return at === -1
    ? { first_name: text, last_name: null }
    : { first_name: text.slice(0, at), last_name: text.slice(at + 1) }
}
