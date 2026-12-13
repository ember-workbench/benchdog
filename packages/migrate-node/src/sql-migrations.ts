import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { STATEMENT_BREAK } from '@benchdog-ts/migrate/compiler'

import { MigrateError } from './errors.js'
import type { Executor } from './executor.js'
import { timeText } from './ledger.js'

export interface SqlMigrationOptions {
  /** `pre` runs before the new code is live. `post` runs after it. */
  phase: 'pre' | 'post'
  /** The table that has the versions that ran. The default is `benchdog_sql_migrations`. */
  table?: string
  /** Gets one line for each file. */
  log?: (line: string) => void
  clock?: () => Date
}

export interface SqlMigrationFile {
  version: string
  name: string
  path: string
  /** True when the leading comments make it a post-deploy migration. */
  post: boolean
}

export interface SqlMigrationResult {
  ran: SqlMigrationFile[]
  /** The post-deploy files that the `pre` phase did not run. */
  skipped: SqlMigrationFile[]
}

const FILE = /^(\d+)_(.+)\.sql$/
// The same rule as `benchdog migrate lint`.
const POST_MARK = /\(post-deploy\)|benchdog:phase\s+post\b/
const NO_TRANSACTION = /benchdog:no-transaction\b/
export const SQL_MIGRATIONS_TABLE = 'benchdog_sql_migrations'

/** The comment lines at the start of a SQL file. */
function leadingComments(text: string): string {
  const lines: string[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    if (!trimmed.startsWith('--') || trimmed === STATEMENT_BREAK) break
    lines.push(trimmed)
  }
  return lines.join('\n')
}

/** True when the leading comments of a SQL file have `benchdog:phase post`. */
export const isPostDeploy = (text: string): boolean => POST_MARK.test(leadingComments(text))

/** The statements of a SQL file. The line `--> statement-breakpoint` is between two of them. */
export function splitStatements(text: string): string[] {
  const statements: string[] = []
  let lines: string[] = []
  const end = (): void => {
    const code = lines.filter(line => !line.trim().startsWith('--')).join('\n')
    if (code.trim() !== '') statements.push(lines.join('\n').trim())
    lines = []
  }
  for (const line of text.split('\n')) {
    if (line.trim() === STATEMENT_BREAK) end()
    else lines.push(line)
  }
  end()
  return statements
}

const byVersion = (a: SqlMigrationFile, b: SqlMigrationFile): number =>
  a.version.length - b.version.length ||
  (a.version < b.version ? -1 : a.version > b.version ? 1 : a.name.localeCompare(b.name))

/** The files `<version>_<name>.sql` of a directory, in the order of their versions. */
export function sqlMigrationFiles(dir: string): SqlMigrationFile[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    throw new MigrateError(`The directory ${dir} is not there.`)
  }
  const files: SqlMigrationFile[] = []
  for (const file of names) {
    const match = FILE.exec(file)
    if (!match) continue
    const path = join(dir, file)
    files.push({
      version: match[1]!,
      name: match[2]!,
      path,
      post: isPostDeploy(readFileSync(path, 'utf8')),
    })
  }
  return files.sort(byVersion)
}

/**
 * Runs the pending SQL migrations of a directory, for an app that has no migrator. A file is
 * `<version>_<name>.sql`. The `pre` phase does not run a post-deploy file. The `post` phase
 * runs each pending file, so that no migration stays behind.
 *
 * Each file runs in one transaction, on one connection. The comment `benchdog:no-transaction`
 * in the leading comments stops that, for a statement that cannot run in a transaction.
 */
export async function runSqlMigrations(
  executor: Executor,
  dir: string,
  options: SqlMigrationOptions,
): Promise<SqlMigrationResult> {
  const { phase, table = SQL_MIGRATIONS_TABLE, log = () => undefined } = options
  if (phase !== 'pre' && phase !== 'post') throw new MigrateError('The phase is pre or post.')
  if (!/^\w+$/.test(table)) throw new MigrateError(`The table name ${table} is not valid.`)
  const clock = options.clock ?? (() => new Date())
  const postgres = executor.dialect === 'postgres'
  const time = postgres ? 'timestamp(6)' : 'datetime(6)'
  await executor.query(
    `CREATE TABLE IF NOT EXISTS ${table} (version varchar(255) NOT NULL, name varchar(255) NOT NULL, ran_at ${time} NOT NULL, PRIMARY KEY (version, name))`,
  )
  // Two files can have one version: two tools made them in the same second. The name is in the key.
  const key = (version: unknown, name: unknown): string => `${String(version)}_${String(name)}`
  const done = new Set(
    (await executor.query(`SELECT version, name FROM ${table}`)).rows.map(row =>
      key(row.version, row.name),
    ),
  )
  const record = postgres
    ? `INSERT INTO ${table} (version, name, ran_at) VALUES ($1, $2, CAST($3 AS timestamp))`
    : `INSERT INTO ${table} (version, name, ran_at) VALUES (?, ?, ?)`
  const result: SqlMigrationResult = { ran: [], skipped: [] }
  for (const file of sqlMigrationFiles(dir)) {
    if (done.has(key(file.version, file.name))) continue
    if (phase === 'pre' && file.post) {
      result.skipped.push(file)
      log(`skipped (post-deploy) ${file.version} ${file.name}`)
      continue
    }
    const text = readFileSync(file.path, 'utf8')
    const run = async (target: Executor): Promise<void> => {
      for (const statement of splitStatements(text)) await target.query(statement)
      await target.query(record, [file.version, file.name, timeText(clock())])
    }
    try {
      if (NO_TRANSACTION.test(leadingComments(text))) await run(executor)
      else await executor.transaction(run)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new MigrateError(`The migration ${file.version}_${file.name} failed: ${message}`, {
        cause: error,
      })
    }
    result.ran.push(file)
    log(`ran ${file.version} ${file.name}`)
  }
  return result
}
