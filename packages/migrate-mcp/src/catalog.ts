import type { Dialect } from '@benchdog-ts/migrate/compiler'

import { ToolError } from './db.js'
import type { Conn, Row } from './db.js'

/**
 * The catalog queries of the server. Each query reads the catalog or the planner statistics.
 * No query reads a row of a table of the app.
 */

export interface ColumnInfo {
  name: string
  type: string
  nullable: boolean
  /** The default expression, as the catalog has it. */
  default: string | null
}

export interface IndexInfo {
  name: string
  unique: boolean
  primary: boolean
  columns: string[]
  /** PostgreSQL: false for an index that a failed CREATE INDEX CONCURRENTLY left. */
  valid?: boolean
  definition?: string
}

export interface ForeignKeyInfo {
  name: string
  columns: string[]
  referencedTable: string
  referencedColumns: string[]
  /** PostgreSQL: false for a NOT VALID constraint. */
  valid?: boolean
}

export interface CheckInfo {
  name: string
  definition: string
  valid: boolean
}

export interface TriggerInfo {
  name: string
  definition: string | null
}

export interface TableInfo {
  name: string
  columns: ColumnInfo[]
  primaryKey: string[]
  indexes: IndexInfo[]
  foreignKeys: ForeignKeyInfo[]
  checks: CheckInfo[]
  triggers: TriggerInfo[]
}

export interface SchemaInfo {
  dialect: Dialect
  tables: TableInfo[]
}

const text = (value: unknown): string => (value == null ? '' : String(value))
const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(text) : [])
const flag = (value: unknown): boolean =>
  value === true || value === 1 || value === 't' || value === 'YES'

const emptyTable = (name: string): TableInfo => ({
  name,
  columns: [],
  primaryKey: [],
  indexes: [],
  foreignKeys: [],
  checks: [],
  triggers: [],
})

const PG_SCOPE = `n.nspname = ANY (current_schemas(false)) AND ($1::text[] IS NULL OR t.relname = ANY ($1::text[]))`

/** The catalog queries of PostgreSQL. They read `pg_catalog` only. */
export const POSTGRES_CATALOG = {
  columns: `SELECT t.relname AS table_name, a.attname AS name,
       pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
       NOT a.attnotnull AS nullable,
       pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_value
FROM pg_catalog.pg_class t
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = t.oid AND d.adnum = a.attnum
WHERE t.relkind IN ('r', 'p') AND ${PG_SCOPE}
ORDER BY t.relname, a.attnum`,
  indexes: `SELECT t.relname AS table_name, i.relname AS name, x.indisunique AS is_unique,
       x.indisprimary AS is_primary, x.indisvalid AS valid,
       pg_catalog.pg_get_indexdef(x.indexrelid) AS definition,
       ARRAY(SELECT pg_catalog.pg_get_indexdef(x.indexrelid, k, true)
             FROM generate_series(1, x.indnkeyatts) AS k ORDER BY k) AS columns
FROM pg_catalog.pg_index x
JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
JOIN pg_catalog.pg_class t ON t.oid = x.indrelid
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
WHERE ${PG_SCOPE}
ORDER BY t.relname, i.relname`,
  constraints: `SELECT t.relname AS table_name, c.conname AS name, c.contype AS type, c.convalidated AS valid,
       pg_catalog.pg_get_constraintdef(c.oid) AS definition, f.relname AS referenced_table,
       ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
             JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
             ORDER BY k.ord) AS columns,
       ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
             JOIN pg_catalog.pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum
             ORDER BY k.ord) AS referenced_columns
FROM pg_catalog.pg_constraint c
JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
LEFT JOIN pg_catalog.pg_class f ON f.oid = c.confrelid
WHERE c.contype IN ('f', 'c') AND ${PG_SCOPE}
ORDER BY t.relname, c.conname`,
  triggers: `SELECT t.relname AS table_name, g.tgname AS name, pg_catalog.pg_get_triggerdef(g.oid) AS definition
FROM pg_catalog.pg_trigger g
JOIN pg_catalog.pg_class t ON t.oid = g.tgrelid
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
WHERE NOT g.tgisinternal AND ${PG_SCOPE}
ORDER BY t.relname, g.tgname`,
  /** The size and the row estimate of a table. `reltuples` is -1 before the first ANALYZE. */
  table: `SELECT n.nspname AS schema_name, t.reltuples::float8 AS row_estimate,
       pg_catalog.pg_table_size(t.oid) AS table_bytes,
       pg_catalog.pg_indexes_size(t.oid) AS index_bytes,
       pg_catalog.pg_total_relation_size(t.oid) AS total_bytes,
       s.last_analyze, s.last_autoanalyze
FROM pg_catalog.pg_class t
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
LEFT JOIN pg_catalog.pg_stat_user_tables s ON s.relid = t.oid
WHERE t.relkind IN ('r', 'p') AND n.nspname = ANY (current_schemas(false)) AND t.relname = $1
ORDER BY array_position(current_schemas(false), n.nspname)
LIMIT 1`,
  /** Only the numbers of `pg_stats`. The value columns of the view are not in the query. */
  columnStats: `SELECT attname AS name, null_frac, n_distinct, avg_width
FROM pg_catalog.pg_stats
WHERE schemaname = $1 AND tablename = $2`,
}

async function postgresSchema(conn: Conn, tables: string[] | null): Promise<TableInfo[]> {
  const found = new Map<string, TableInfo>()
  const table = (row: Row): TableInfo => {
    const name = text(row.table_name)
    let info = found.get(name)
    if (!info) found.set(name, (info = emptyTable(name)))
    return info
  }
  for (const row of (await conn.query(POSTGRES_CATALOG.columns, [tables])).rows) {
    table(row).columns.push({
      name: text(row.name),
      type: text(row.type),
      nullable: flag(row.nullable),
      default: row.default_value == null ? null : text(row.default_value),
    })
  }
  for (const row of (await conn.query(POSTGRES_CATALOG.indexes, [tables])).rows) {
    const info = table(row)
    const index: IndexInfo = {
      name: text(row.name),
      unique: flag(row.is_unique),
      primary: flag(row.is_primary),
      columns: list(row.columns).map(column => column.replace(/^"(.*)"$/, '$1')),
      valid: flag(row.valid),
      definition: text(row.definition),
    }
    info.indexes.push(index)
    if (index.primary) info.primaryKey = index.columns
  }
  for (const row of (await conn.query(POSTGRES_CATALOG.constraints, [tables])).rows) {
    const info = table(row)
    if (row.type === 'f') {
      info.foreignKeys.push({
        name: text(row.name),
        columns: list(row.columns),
        referencedTable: text(row.referenced_table),
        referencedColumns: list(row.referenced_columns),
        valid: flag(row.valid),
      })
    } else {
      info.checks.push({
        name: text(row.name),
        definition: text(row.definition),
        valid: flag(row.valid),
      })
    }
  }
  for (const row of (await conn.query(POSTGRES_CATALOG.triggers, [tables])).rows) {
    table(row).triggers.push({ name: text(row.name), definition: text(row.definition) })
  }
  return [...found.values()]
}

async function sqliteSchema(conn: Conn, tables: string[] | null): Promise<TableInfo[]> {
  const names = (
    await conn.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
  ).rows
    .map(row => text(row.name))
    .filter(name => tables === null || tables.includes(name))
  const out: TableInfo[] = []
  for (const name of names) out.push(await sqliteTable(conn, name))
  return out
}

async function sqliteTable(conn: Conn, name: string): Promise<TableInfo> {
  const info = emptyTable(name)
  const columns = (
    await conn.query(
      'SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?) ORDER BY cid',
      [name],
    )
  ).rows
  for (const row of columns) {
    info.columns.push({
      name: text(row.name),
      type: text(row.type),
      nullable: !flag(row.notnull),
      default: row.dflt_value == null ? null : text(row.dflt_value),
    })
  }
  info.primaryKey = columns
    .filter(row => Number(row.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map(row => text(row.name))
  info.indexes = await sqliteIndexes(conn, name)
  info.foreignKeys = await sqliteForeignKeys(conn, name)
  const triggers = await conn.query(
    "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? ORDER BY name",
    [name],
  )
  info.triggers = triggers.rows.map(row => ({
    name: text(row.name),
    definition: row.sql == null ? null : text(row.sql),
  }))
  return info
}

async function sqliteIndexes(conn: Conn, table: string): Promise<IndexInfo[]> {
  const indexes = (
    await conn.query('SELECT name, "unique", origin FROM pragma_index_list(?) ORDER BY name', [
      table,
    ])
  ).rows
  const out: IndexInfo[] = []
  for (const row of indexes) {
    const parts = await conn.query('SELECT name FROM pragma_index_info(?) ORDER BY seqno', [
      text(row.name),
    ])
    out.push({
      name: text(row.name),
      unique: flag(row.unique),
      primary: row.origin === 'pk',
      // An index on an expression has no column name.
      columns: parts.rows.map(part => (part.name == null ? '(expression)' : text(part.name))),
    })
  }
  return out
}

async function sqliteForeignKeys(conn: Conn, table: string): Promise<ForeignKeyInfo[]> {
  const keys = new Map<number, ForeignKeyInfo>()
  const foreign = await conn.query(
    'SELECT id, "table", "from", "to" FROM pragma_foreign_key_list(?) ORDER BY id, seq',
    [table],
  )
  for (const row of foreign.rows) {
    const id = Number(row.id)
    let key = keys.get(id)
    if (!key) {
      key = {
        name: `fk_${id}`,
        columns: [],
        referencedTable: text(row.table),
        referencedColumns: [],
      }
      keys.set(id, key)
    }
    key.columns.push(text(row.from))
    if (row.to != null) key.referencedColumns.push(text(row.to))
  }
  return [...keys.values()]
}

/** MySQL: best effort, from `information_schema`. This path has no test on a MySQL server. */
async function mysqlSchema(conn: Conn, tables: string[] | null): Promise<TableInfo[]> {
  const found = new Map<string, TableInfo>()
  const table = (name: unknown): TableInfo | undefined => {
    const key = text(name)
    if (tables !== null && !tables.includes(key)) return undefined
    let info = found.get(key)
    if (!info) found.set(key, (info = emptyTable(key)))
    return info
  }
  await mysqlColumns(conn, table)
  await mysqlIndexes(conn, table)
  await mysqlForeignKeys(conn, table)
  await mysqlTriggers(conn, table)
  return [...found.values()]
}

type TableLookup = (name: unknown) => TableInfo | undefined

async function mysqlColumns(conn: Conn, table: TableLookup): Promise<void> {
  const columns = await conn.query(
    `SELECT TABLE_NAME AS table_name, COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable,
            COLUMN_DEFAULT AS default_value
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
     ORDER BY TABLE_NAME, ORDINAL_POSITION`,
  )
  for (const row of columns.rows) {
    table(row.table_name)?.columns.push({
      name: text(row.name),
      type: text(row.type),
      nullable: flag(row.nullable),
      default: row.default_value == null ? null : text(row.default_value),
    })
  }
}

async function mysqlIndexes(conn: Conn, table: TableLookup): Promise<void> {
  const indexes = await conn.query(
    `SELECT TABLE_NAME AS table_name, INDEX_NAME AS name, NON_UNIQUE AS non_unique, COLUMN_NAME AS column_name
     FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()
     ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
  )
  for (const row of indexes.rows) {
    const info = table(row.table_name)
    if (!info) continue
    let index = info.indexes.find(item => item.name === text(row.name))
    if (!index) {
      index = {
        name: text(row.name),
        unique: Number(row.non_unique) === 0,
        primary: row.name === 'PRIMARY',
        columns: [],
      }
      info.indexes.push(index)
    }
    index.columns.push(row.column_name == null ? '(expression)' : text(row.column_name))
    if (index.primary) info.primaryKey = index.columns
  }
}

async function mysqlForeignKeys(conn: Conn, table: TableLookup): Promise<void> {
  const foreign = await conn.query(
    `SELECT TABLE_NAME AS table_name, CONSTRAINT_NAME AS name, COLUMN_NAME AS column_name,
            REFERENCED_TABLE_NAME AS referenced_table, REFERENCED_COLUMN_NAME AS referenced_column
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
     ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
  )
  for (const row of foreign.rows) {
    const info = table(row.table_name)
    if (!info) continue
    let key = info.foreignKeys.find(item => item.name === text(row.name))
    if (!key) {
      key = {
        name: text(row.name),
        columns: [],
        referencedTable: text(row.referenced_table),
        referencedColumns: [],
      }
      info.foreignKeys.push(key)
    }
    key.columns.push(text(row.column_name))
    key.referencedColumns.push(text(row.referenced_column))
  }
}

async function mysqlTriggers(conn: Conn, table: TableLookup): Promise<void> {
  const triggers = await conn.query(
    `SELECT EVENT_OBJECT_TABLE AS table_name, TRIGGER_NAME AS name, ACTION_TIMING AS timing,
            EVENT_MANIPULATION AS event, ACTION_STATEMENT AS body
     FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()
     ORDER BY EVENT_OBJECT_TABLE, TRIGGER_NAME`,
  )
  for (const row of triggers.rows) {
    table(row.table_name)?.triggers.push({
      name: text(row.name),
      definition: `${text(row.timing)} ${text(row.event)} ${text(row.body)}`,
    })
  }
}

/**
 * The tables of the database, from the catalog: columns, primary keys, indexes, foreign keys,
 * checks and triggers. PostgreSQL: the schemas of the search path.
 */
export async function inspectSchema(conn: Conn, tables?: readonly string[]): Promise<SchemaInfo> {
  const names = tables && tables.length > 0 ? [...tables] : null
  const found =
    conn.dialect === 'postgres'
      ? await postgresSchema(conn, names)
      : conn.dialect === 'sqlite'
        ? await sqliteSchema(conn, names)
        : await mysqlSchema(conn, names)
  return { dialect: conn.dialect, tables: found }
}

export interface ColumnStatistics {
  name: string
  /** The part of the rows that have NULL, from 0 to 1. Null when the planner has no number. */
  nullFraction: number | null
  /** The estimate of the number of different values. Null when the planner has no number. */
  distinctEstimate: number | null
  /** PostgreSQL: the average width of a value, in bytes. */
  averageWidth?: number | null
}

export interface TableStatistics {
  dialect: Dialect
  table: string
  /** The row estimate of the planner. Null when the planner has no statistics. */
  rowEstimate: number | null
  tableBytes: number | null
  indexBytes: number | null
  totalBytes: number | null
  /** The time of the last ANALYZE, when the engine has it. */
  analyzedAt: string | null
  columns: ColumnStatistics[]
  notes: string[]
}

const numberOrNull = (value: unknown): number | null => (value == null ? null : Number(value))

/**
 * The planner statistics of a table: a row estimate, the size, and for each column the NULL
 * fraction and the distinct estimate. The result has numbers and column names only. It has no
 * value of a row: the queries do not read `most_common_vals`, `histogram_bounds` or a table.
 */
export async function tableStatistics(conn: Conn, table: string): Promise<TableStatistics> {
  const schema = await inspectSchema(conn, [table])
  const info = schema.tables[0]
  if (!info) throw new ToolError('table_missing', `The table ${table} is not in the database.`)
  const base: TableStatistics = {
    dialect: conn.dialect,
    table,
    rowEstimate: null,
    tableBytes: null,
    indexBytes: null,
    totalBytes: null,
    analyzedAt: null,
    columns: info.columns.map(column => ({
      name: column.name,
      nullFraction: null,
      distinctEstimate: null,
    })),
    notes: [],
  }
  if (conn.dialect === 'postgres') return postgresStatistics(conn, info, base)
  if (conn.dialect === 'sqlite') return sqliteStatistics(conn, info, base)
  return mysqlStatistics(conn, base)
}

/** The time of the last ANALYZE or autoanalyze of a PostgreSQL table row, as ISO text. */
function latestAnalyze(row: Row): string | null {
  const analyzed = [row.last_analyze, row.last_autoanalyze]
    .filter(value => value != null)
    .map(value => (value instanceof Date ? value.toISOString() : text(value)))
    .sort()
    .at(-1)
  return analyzed ?? null
}

function postgresColumnStatistics(
  name: string,
  item: Row | undefined,
  estimate: number,
): ColumnStatistics {
  if (!item) return { name, nullFraction: null, distinctEstimate: null, averageWidth: null }
  const distinct = Number(item.n_distinct)
  // A negative n_distinct is a part of the row count.
  const estimateOf =
    distinct >= 0 ? distinct : estimate < 0 ? null : Math.round(-distinct * estimate)
  return {
    name,
    nullFraction: Number(item.null_frac),
    distinctEstimate: estimateOf,
    averageWidth: numberOrNull(item.avg_width),
  }
}

async function postgresStatistics(
  conn: Conn,
  info: TableInfo,
  base: TableStatistics,
): Promise<TableStatistics> {
  const table = base.table
  const row = (await conn.query(POSTGRES_CATALOG.table, [table])).rows[0]
  if (!row) throw new ToolError('table_missing', `The table ${table} is not in the database.`)
  const estimate = Number(row.row_estimate)
  base.rowEstimate = estimate < 0 ? null : estimate
  base.tableBytes = numberOrNull(row.table_bytes)
  base.indexBytes = numberOrNull(row.index_bytes)
  base.totalBytes = numberOrNull(row.total_bytes)
  base.analyzedAt = latestAnalyze(row)
  if (estimate < 0) base.notes.push('The table has no planner statistics. Run ANALYZE on it.')
  const stats = await conn.query(POSTGRES_CATALOG.columnStats, [text(row.schema_name), table])
  const byName = new Map(stats.rows.map(item => [text(item.name), item]))
  base.columns = info.columns.map(column =>
    postgresColumnStatistics(column.name, byName.get(column.name), estimate),
  )
  if (stats.rows.length === 0 && estimate >= 0) {
    base.notes.push(
      'pg_stats has no row for this table. The role cannot read it, or ANALYZE did not run.',
    )
  }
  return base
}

/** Sets the row estimate and the distinct estimate of the first column of an index. */
function applySqliteStat(base: TableStatistics, info: TableInfo, row: Row): void {
  const numbers = text(row.stat).split(' ').map(Number)
  const [rows, perValue] = numbers
  if (rows !== undefined && !Number.isNaN(rows)) base.rowEstimate = rows
  const index = info.indexes.find(item => item.name === text(row.idx))
  const first = index?.columns[0]
  // The second number is the average count of rows for one value of the first column.
  if (first && rows !== undefined && perValue !== undefined && perValue > 0) {
    const column = base.columns.find(item => item.name === first)
    if (column) column.distinctEstimate = Math.round(rows / perValue)
  }
}

async function sqliteStatistics(
  conn: Conn,
  info: TableInfo,
  base: TableStatistics,
): Promise<TableStatistics> {
  const table = base.table
  base.notes.push('SQLite has no NULL fraction in its statistics.')
  try {
    const rows = (await conn.query('SELECT idx, stat FROM sqlite_stat1 WHERE tbl = ?', [table]))
      .rows
    for (const row of rows) applySqliteStat(base, info, row)
    if (rows.length === 0) base.notes.push('The table has no planner statistics. Run ANALYZE.')
  } catch {
    base.notes.push('The database has no planner statistics. Run ANALYZE.')
  }
  try {
    const size = await conn.query('SELECT sum(pgsize) AS bytes FROM dbstat WHERE name = ?', [table])
    base.tableBytes = numberOrNull(size.rows[0]?.bytes)
  } catch {
    base.notes.push('This SQLite build has no dbstat table. The size is not known.')
  }
  return base
}

async function mysqlStatistics(conn: Conn, base: TableStatistics): Promise<TableStatistics> {
  const table = base.table
  base.notes.push(
    'MySQL: the statistics have no NULL fraction. The distinct estimate is for indexed columns only.',
  )
  const row = (
    await conn.query(
      `SELECT TABLE_ROWS AS row_estimate, DATA_LENGTH AS table_bytes, INDEX_LENGTH AS index_bytes
       FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [table],
    )
  ).rows[0]
  if (row) {
    base.rowEstimate = numberOrNull(row.row_estimate)
    base.tableBytes = numberOrNull(row.table_bytes)
    base.indexBytes = numberOrNull(row.index_bytes)
    base.totalBytes =
      base.tableBytes === null || base.indexBytes === null
        ? null
        : base.tableBytes + base.indexBytes
  }
  const cardinality = await conn.query(
    `SELECT COLUMN_NAME AS name, max(CARDINALITY) AS distinct_estimate
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND SEQ_IN_INDEX = 1 GROUP BY COLUMN_NAME`,
    [table],
  )
  for (const item of cardinality.rows) {
    const column = base.columns.find(found => found.name === text(item.name))
    if (column) column.distinctEstimate = numberOrNull(item.distinct_estimate)
  }
  return base
}
