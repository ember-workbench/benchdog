import { quoteName } from '../expr.js'
import type { Dialect } from '../expr.js'
import type { Plan, TargetColumn } from '../types.js'
import { LEDGER_TABLES } from './ledger.js'
import type { LedgerColumn, LedgerTable } from './ledger.js'
import type { MigrationRef } from './manifest.js'
import type { MigrationInput } from './migration-input.js'
import { railsVersion } from './rails.js'
import { outboxSql } from './statements-cross.js'
import { linkOf } from './statements-two.js'
import type { TriggerSql } from './triggers.js'

/** The migrators that take SQL statements: plain SQL files, the Node migrators and Alembic. */
export type SqlMigrator = 'sql' | 'prisma' | 'drizzle' | 'kysely' | 'alembic'

export const SQL_MIGRATORS: readonly SqlMigrator[] = [
  'sql',
  'prisma',
  'drizzle',
  'kysely',
  'alembic',
]

export interface SqlOptions {
  migrator: SqlMigrator
  /** The directory of the migrations, from the root of the app. */
  dir: string
  now: Date
  taken: readonly string[]
  /** Alembic: the revision that is the head now, or null when there is none. */
  latest: string | null
}

/** The default directory of the migrations of each migrator. */
export const SQL_DIRS: Record<SqlMigrator, string> = {
  sql: 'db/migrations',
  prisma: 'prisma/migrations',
  drizzle: 'drizzle',
  kysely: 'migrations',
  alembic: 'alembic/versions',
}

const LEDGER_TYPES: Record<Dialect, Record<LedgerColumn['type'], string>> = {
  postgres: {
    string: 'varchar(255)',
    text: 'text',
    integer: 'integer',
    bigint: 'bigint',
    boolean: 'boolean',
    date: 'date',
    datetime: 'timestamp(6)',
  },
  mysql: {
    string: 'varchar(255)',
    text: 'text',
    integer: 'int',
    bigint: 'bigint',
    boolean: 'tinyint(1)',
    date: 'date',
    datetime: 'datetime(6)',
  },
  sqlite: {
    string: 'varchar(255)',
    text: 'text',
    integer: 'integer',
    bigint: 'bigint',
    boolean: 'boolean',
    date: 'date',
    datetime: 'datetime(6)',
  },
}

const SERIAL: Record<Dialect, string> = {
  postgres: 'bigserial PRIMARY KEY',
  mysql: 'bigint NOT NULL AUTO_INCREMENT PRIMARY KEY',
  sqlite: 'integer PRIMARY KEY AUTOINCREMENT',
}

const literal = (value: string | number | boolean, dialect: Dialect): string => {
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`
  if (typeof value === 'boolean') return dialect === 'postgres' ? String(value) : value ? '1' : '0'
  return String(value)
}

function ledgerColumn(column: LedgerColumn, dialect: Dialect): string {
  const q = quoteName(column.name, dialect)
  const type =
    column.type === 'string' && column.limit !== undefined
      ? `varchar(${column.limit})`
      : LEDGER_TYPES[dialect][column.type]
  const parts = [`${q} ${type}`, column.null === true ? 'NULL' : 'NOT NULL']
  if (column.default !== undefined) parts.push(`DEFAULT ${literal(column.default, dialect)}`)
  return parts.join(' ')
}

function ledgerTable(table: LedgerTable, dialect: Dialect): string[] {
  const q = (name: string): string => quoteName(name, dialect)
  const id =
    table.primaryKey === 'string'
      ? `${q('id')} varchar(255) NOT NULL PRIMARY KEY`
      : `${q('id')} ${SERIAL[dialect]}`
  const columns = [id, ...table.columns.map(column => ledgerColumn(column, dialect))]
  const indexes = table.indexes.map(index => {
    const name = `idx_${table.name.replace('benchdog_migration', 'bdm')}_${index.columns.join('_')}`
    return `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${q(name.slice(0, 63))} ON ${q(table.name)} (${index.columns.map(q).join(', ')})`
  })
  return [`CREATE TABLE ${q(table.name)} (\n  ${columns.join(',\n  ')}\n)`, ...indexes]
}

/** The statements that make the ledger tables. */
export const ledgerSql = (dialect: Dialect): string[] =>
  LEDGER_TABLES.flatMap(table => ledgerTable(table, dialect))

const COLUMN_TYPES: Record<Dialect, Record<string, string>> = {
  postgres: {
    text: 'text',
    string: 'varchar',
    integer: 'integer',
    bigint: 'bigint',
    decimal: 'numeric',
    float: 'double precision',
    boolean: 'boolean',
    date: 'date',
    datetime: 'timestamp(6)',
    json: 'jsonb',
    uuid: 'uuid',
    binary: 'bytea',
  },
  mysql: {
    text: 'text',
    string: 'varchar',
    integer: 'int',
    bigint: 'bigint',
    decimal: 'decimal',
    float: 'double',
    boolean: 'tinyint(1)',
    date: 'date',
    datetime: 'datetime(6)',
    json: 'json',
    uuid: 'char(36)',
    binary: 'blob',
  },
  sqlite: {
    text: 'text',
    string: 'varchar',
    integer: 'integer',
    bigint: 'bigint',
    decimal: 'decimal',
    float: 'float',
    boolean: 'boolean',
    date: 'date',
    datetime: 'datetime(6)',
    json: 'json',
    uuid: 'varchar(36)',
    binary: 'blob',
  },
}

/** The SQL type of a target column. */
export function sqlType(column: TargetColumn, dialect: Dialect): string {
  const base = COLUMN_TYPES[dialect][column.type] ?? column.type
  if (column.type === 'string') return `${base}(${column.limit ?? 255})`
  if (column.type === 'decimal' && column.precision !== undefined) {
    return `${base}(${column.precision}, ${column.scale ?? 0})`
  }
  return base
}

type SqlSteps = { up: string[]; down: string[] }

/** The plan, the dialect and the quoted target table of the expand step. */
interface ExpandTarget {
  plan: Plan
  dialect: Dialect
  table: string
}

/** A new table: the key column first, then each target column as nullable. */
function createTableSteps(
  { plan, dialect, table }: ExpandTarget,
  keyColumn: (q: (name: string) => string) => string,
  extra: () => SqlSteps = () => ({ up: [], down: [] }),
): SqlSteps {
  const q = (name: string): string => quoteName(name, dialect)
  const columns = [
    keyColumn(q),
    ...plan.target.columns.map(column => `${q(column.name)} ${sqlType(column, dialect)} NULL`),
  ]
  const more = extra()
  return {
    up: [`CREATE TABLE ${table} (\n  ${columns.join(',\n  ')}\n)`, ...more.up],
    down: [...more.down, `DROP TABLE ${table}`],
  }
}

/** The expand step adds each column as nullable. The contract step sets NOT NULL. */
function addColumnSteps(
  { plan, dialect, table }: ExpandTarget,
  triggers: TriggerSql | null,
): SqlSteps {
  const q = (name: string): string => quoteName(name, dialect)
  const adds = plan.target.columns.map(
    column => `ALTER TABLE ${table} ADD COLUMN ${q(column.name)} ${sqlType(column, dialect)} NULL`,
  )
  const drops = plan.target.columns.map(
    column => `ALTER TABLE ${table} DROP COLUMN ${q(column.name)}`,
  )
  return {
    up: [...adds, ...(triggers?.create ?? [])],
    down: [...(triggers?.drop ?? []), ...drops],
  }
}

/** The statements of the expand step: the new columns, then the sync triggers. */
export function expandSql(
  plan: Plan,
  dialect: Dialect,
  triggers: TriggerSql | null,
): { up: string[]; down: string[] } {
  const target = { plan, dialect, table: quoteName(plan.target.table, dialect) }
  if (plan.shape === 'cross_store') {
    // The key of a Redis hash is text. The outbox holds the writes after the cut over.
    const key = (q: (name: string) => string): string =>
      `${q(plan.target.key ?? plan.source.key ?? 'id')} varchar(255) NOT NULL PRIMARY KEY`
    return createTableSteps(target, key, () => {
      const outbox = outboxSql(plan.id, dialect)
      return { up: outbox.create, down: outbox.drop }
    })
  }
  if (plan.shape === 'table_rewrite') {
    // The new table has the key of the old table. Each column is nullable until the contract.
    const key = (q: (name: string) => string): string =>
      `${q(linkOf(plan))} bigint NOT NULL PRIMARY KEY`
    return createTableSteps(target, key)
  }
  return addColumnSteps(target, triggers)
}

/**
 * The SQL form of the ledger guard. The statements fail when the migration is not in the
 * `cleanup_merged` phase, is not active, or is not from this plan.
 */
export function guardSql(id: string, hash: string, dialect: Dialect): string[] {
  const q = (name: string): string => quoteName(name, dialect)
  const found =
    `SELECT 1 FROM ${q('benchdog_migrations')} WHERE ${q('id')} = '${id}' ` +
    `AND ${q('phase')} = 'cleanup_merged' AND ${q('status')} = 'active' AND ${q('plan_hash')} = '${hash}'`
  if (dialect === 'postgres') {
    return [
      `DO $bdm$ BEGIN IF NOT EXISTS (${found}) THEN ` +
        `RAISE EXCEPTION 'Benchdog Migrate: ${id} is not in the cleanup_merged phase of this plan. Do not drop the old columns.'; ` +
        `END IF; END $bdm$`,
    ]
  }
  // MySQL and SQLite have no block that can raise. The insert of NULL into this table fails.
  const guard = q(`bdm_guard_${id}`.slice(0, 60))
  // A guard that failed on this connection can leave its table. Remove it first.
  const temporary = dialect === 'mysql' ? 'TEMPORARY ' : ''
  return [
    `DROP ${temporary}TABLE IF EXISTS ${guard}`,
    `CREATE TEMPORARY TABLE ${guard} (${q('in_cleanup_merged_phase')} integer NOT NULL CHECK (${q('in_cleanup_merged_phase')} = 1))`,
    `INSERT INTO ${guard} (${q('in_cleanup_merged_phase')}) SELECT (${found})`,
    `DROP TABLE ${guard}`,
  ]
}

/** The statements that set NOT NULL on the required target columns. */
function notNullSql(plan: Plan, dialect: Dialect): string[] {
  const q = (name: string): string => quoteName(name, dialect)
  const table = q(plan.target.table)
  return plan.target.columns
    .filter(column => column.nullable === false)
    .flatMap(column => {
      const name = q(column.name)
      if (dialect === 'postgres') {
        // A CHECK that is valid lets PostgreSQL set NOT NULL with no scan under a long lock.
        const constraint = q(`bdm_${plan.id}_${column.name}_not_null`.slice(0, 63))
        return [
          `ALTER TABLE ${table} ADD CONSTRAINT ${constraint} CHECK (${name} IS NOT NULL) NOT VALID`,
          `ALTER TABLE ${table} VALIDATE CONSTRAINT ${constraint}`,
          `ALTER TABLE ${table} ALTER COLUMN ${name} SET NOT NULL`,
          `ALTER TABLE ${table} DROP CONSTRAINT ${constraint}`,
        ]
      }
      if (dialect === 'mysql') {
        return [`ALTER TABLE ${table} MODIFY ${name} ${sqlType(column, dialect)} NOT NULL`]
      }
      // SQLite cannot change a column to NOT NULL without a new table. The column stays nullable.
      return []
    })
}

/** A table rewrite removes the old table. The other shapes remove the old columns. */
function removeSql(plan: Plan, dialect: Dialect): string[] {
  const q = (name: string): string => quoteName(name, dialect)
  if (plan.shape === 'table_rewrite') return [`DROP TABLE ${q(plan.source.table)}`]
  return plan.source.columns.map(
    column => `ALTER TABLE ${q(plan.source.table)} DROP COLUMN ${q(column)}`,
  )
}

/**
 * The statements of the contract step: the ledger guard, then the triggers go, then NOT NULL,
 * then the old columns go. There is no way back from it without a restore.
 */
export function contractSql(
  plan: Plan,
  hash: string,
  dialect: Dialect,
  triggers: TriggerSql | null,
): string[] {
  const notNull = notNullSql(plan, dialect)
  // A cross-store plan removes the outbox. The runtime removes the keys of the old store.
  if (plan.shape === 'cross_store') {
    return [...guardSql(plan.id, hash, dialect), ...notNull, ...outboxSql(plan.id, dialect).drop]
  }
  const removes = removeSql(plan, dialect)
  return [...guardSql(plan.id, hash, dialect), ...(triggers?.drop ?? []), ...notNull, ...removes]
}

/** The first version at or after the time that the app does not have. */
function freeVersion(options: SqlOptions, offsetSeconds = 0): string {
  let offset = offsetSeconds
  while (options.taken.includes(railsVersion(options.now, offset))) offset++
  return railsVersion(options.now, offset)
}

const EXTENSIONS: Record<SqlMigrator, string> = {
  sql: '.sql',
  prisma: '/migration.sql',
  drizzle: '/migration.sql',
  kysely: '.ts',
  alembic: '.py',
}

const ref = (options: SqlOptions, version: string, name: string): MigrationRef => ({
  version,
  name,
  file: `${options.dir}/${version}_${name}${EXTENSIONS[options.migrator]}`,
})

/** The mark between two statements of a SQL file. Drizzle and the Benchdog runner split on it. */
export const STATEMENT_BREAK = '--> statement-breakpoint'

function sqlFile(migrator: SqlMigrator, header: string[], statements: string[]): string {
  const comments = header.map(line => `-- ${line}`).join('\n')
  // Prisma runs the file as it is. The other runners split it at the mark.
  const between = migrator === 'prisma' ? ';\n\n' : `;\n${STATEMENT_BREAK}\n`
  return `${comments}\n\n${statements.join(between)};\n`
}

const tsString = (sql: string): string => JSON.stringify(sql)

function kyselyFile(header: string[], up: string[], down: string[] | string): string {
  const run = (statements: string[]): string =>
    statements.map(sql => `  await sql.raw(${tsString(sql)}).execute(db)`).join('\n')
  const downBody = typeof down === 'string' ? `  throw new Error(${tsString(down)})` : run(down)
  // A down step that only throws does not use the database.
  const downArg = typeof down === 'string' ? '_db' : 'db'
  return `${header.map(line => `// ${line}`).join('\n')}
import { sql } from 'kysely'
import type { Kysely } from 'kysely'

export async function up(db: Kysely<unknown>): Promise<void> {
${run(up)}
}

export async function down(${downArg}: Kysely<unknown>): Promise<void> {
${downBody}
}
`
}

/** The parts of a Python migration of Alembic. */
interface AlembicParts {
  header: string[]
  revision: string
  downRevision: string | null
  up: string[]
  down: string[] | string
}

function alembicFile(parts: AlembicParts): string {
  const { header, revision, downRevision, up, down } = parts
  // The driver runs each statement as it is: SQLAlchemy does not read `:name` in it.
  const run = (statements: string[]): string =>
    statements.map(sql => `    bind.exec_driver_sql(${JSON.stringify(sql)})`).join('\n')
  const downBody =
    typeof down === 'string'
      ? `    raise RuntimeError(${JSON.stringify(down)})`
      : `    bind = op.get_bind()\n${run(down)}`
  return `"""${header.join('\n')}
"""

from alembic import op

revision = ${JSON.stringify(revision)}
down_revision = ${downRevision === null ? 'None' : JSON.stringify(downRevision)}
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
${run(up)}


def downgrade() -> None:
${downBody}
`
}

/** What the file of a migration holds: the header, the version, the steps up and down. */
interface FileSpec {
  options: SqlOptions
  dialect: Dialect
  header: string[]
  migration: MigrationRef
  latest: string | null
  up: string[]
  down: string[] | string
}

function file({ options, dialect, header, migration, latest, up, down }: FileSpec): string {
  if (options.migrator === 'kysely') return kyselyFile(header, up, down)
  if (options.migrator === 'alembic') {
    // The drivers of PostgreSQL and MySQL read `%` as the start of a parameter. SQLite does not.
    const escape = (sql: string): string => (dialect === 'sqlite' ? sql : sql.replaceAll('%', '%%'))
    const downSql = typeof down === 'string' ? down : down.map(escape)
    return alembicFile({
      header,
      revision: migration.version,
      downRevision: latest,
      up: up.map(escape),
      down: downSql,
    })
  }
  return sqlFile(options.migrator, header, up)
}

/** What the writer of a SQL migration reads: the input of every migrator, and the dialect. */
type SqlMigrationInput = MigrationInput<SqlOptions> & { dialect: Dialect }

/** The pre-deploy migration of a SQL migrator. */
function sqlExpand(input: SqlMigrationInput): {
  ref: MigrationRef
  content: string
} {
  const { plan, hash, dialect, options, previous } = input
  const migration = previous ?? ref(options, freeVersion(options), `benchdog_${plan.id}_expand`)
  const { up, down } = expandSql(plan, dialect, input.triggers ?? null)
  const header = [
    `Benchdog Migrate: ${plan.id}, expand (pre-deploy). Benchdog wrote this file from the plan.`,
    `Plan hash: ${hash}`,
    'Do not edit it. Change the plan, then run `benchdog migrate compile` again.',
  ]
  return {
    ref: migration,
    content: file({ options, dialect, header, migration, latest: options.latest, up, down }),
  }
}

/** What the contract step removes. */
const removedOf = (plan: Plan): string => (plan.shape === 'table_rewrite' ? 'table' : 'columns')

/** The post-deploy migration of a SQL migrator. It starts with the ledger guard. */
function sqlContract(input: SqlMigrationInput): {
  ref: MigrationRef
  content: string
} {
  const { plan, hash, dialect, options, previous } = input
  const migration =
    previous ?? ref(options, freeVersion(options, 1), `benchdog_${plan.id}_contract`)
  const header = [
    `Benchdog Migrate: ${plan.id}, contract (post-deploy). Benchdog wrote this file from the plan.`,
    'benchdog:phase post',
    `Plan hash: ${hash}`,
    'It starts with the ledger guard: it fails when the phase is not cleanup_merged.',
    `It removes the old ${removedOf(plan)}. There is no way back from it without a restore.`,
  ]
  const up = contractSql(plan, hash, dialect, input.triggers ?? null)
  const down = `Benchdog Migrate: ${plan.id} removed the old ${removedOf(plan)}.`
  return {
    ref: migration,
    content: file({ options, dialect, header, migration, latest: options.latest, up, down }),
  }
}

/** The migration that makes the ledger tables, for `benchdog migrate init`. */
export function sqlLedgerMigration(
  dialect: Dialect,
  options: SqlOptions,
): { ref: MigrationRef; content: string } {
  const migration = ref(options, freeVersion(options), 'create_benchdog_migrate_ledger')
  const header = [
    'Benchdog Migrate: the ledger. These tables hold the phase, the jobs, the checks, the',
    'writers and the events of each migration. Benchdog wrote this file.',
  ]
  const up = ledgerSql(dialect)
  const down = [...LEDGER_TABLES]
    .reverse()
    .map(table => `DROP TABLE ${quoteName(table.name, dialect)}`)
  return {
    ref: migration,
    content: file({ options, dialect, header, migration, latest: options.latest, up, down }),
  }
}

export function sqlExpandMigration(
  plan: Plan,
  hash: string,
  dialect: Dialect,
  options: SqlOptions,
  previous: MigrationRef | null,
  triggers: TriggerSql | null,
): { ref: MigrationRef; content: string } {
  return sqlExpand({ plan, hash, dialect, options, previous, triggers })
}

export function sqlContractMigration(
  plan: Plan,
  hash: string,
  dialect: Dialect,
  options: SqlOptions,
  previous: MigrationRef | null,
  triggers: TriggerSql | null,
): { ref: MigrationRef; content: string } {
  return sqlContract({ plan, hash, dialect, options, previous, triggers })
}
