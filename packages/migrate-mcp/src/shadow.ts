import { createHash, randomBytes } from 'node:crypto'

import type { Plan } from '@benchdog-ts/migrate'
import { explainMigration, quoteName, splitSql } from '@benchdog-ts/migrate/compiler'
import type {
  Dialect,
  ExplainFinding,
  Explanation,
  PlanProblem,
  Statement,
} from '@benchdog-ts/migrate/compiler'

import { inspectSchema } from './catalog.js'
import type { ColumnInfo, TableInfo } from './catalog.js'
import { ToolError, databaseKey, dialectOfUrl, openConn, openSqlite } from './db.js'
import type { Conn } from './db.js'
import { compileAsSql, withMain } from './tools.js'
import type { Config } from './tools.js'

export interface ShadowStep {
  name:
    | 'setup'
    | 'fixtures'
    | 'up'
    | 'backfill'
    | 'forward_diff'
    | 'invariants'
    | 'backfill_again'
    | 'down'
    | 'up_again'
    | 'cleanup'
  status: 'pass' | 'fail' | 'not_checked' | 'skipped'
  /** The measured time of the step. */
  ms: number
  detail: string
}

export type ShadowResult =
  | {
      ok: boolean
      planId: string
      planHash: string
      dialect: Dialect
      /** The number of synthetic rows in the source table. */
      rows: number
      steps: ShadowStep[]
      /** The record of each expand statement. A `trace` finding has a value that was measured here. */
      statements: Explanation[]
      notChecked: string[]
      notes: string[]
    }
  | { ok: false; problems: PlanProblem[] }

/**
 * Refuses a shadow URL that is not safe: it is not set, or it names the database of the app.
 * The server writes only to the shadow database.
 */
export function checkShadowUrl(config: Config): string {
  if (!config.shadowUrl) {
    throw new ToolError(
      'no_shadow',
      'BENCHDOG_MIGRATE_SHADOW_URL is not set. shadow_apply runs only on a throwaway database.',
    )
  }
  if (
    config.databaseUrl &&
    (config.shadowUrl === config.databaseUrl ||
      databaseKey(config.shadowUrl) === databaseKey(config.databaseUrl))
  ) {
    throw new ToolError(
      'shadow_is_main',
      'BENCHDOG_MIGRATE_SHADOW_URL names the database of the app. shadow_apply does not write to that database. Give a different, throwaway database.',
    )
  }
  return config.shadowUrl
}

/* ------------------------------------------------------------------------------------------
 * Fixture rows
 * ---------------------------------------------------------------------------------------- */

const NO_VALUE = Symbol('no value')

const INTEGER_TYPE = /^(?:(?:small|big|tiny|medium)?int|integer|int[248]\b|(?:small|big)?serial)/
const TEXT_TYPE =
  /^(?:character varying|varchar|character|char|bpchar|nvarchar|text|citext|string|clob)/

function numericValue(type: string, i: number): number {
  const scale = /^(?:numeric|decimal)\(\d+\s*,\s*(\d+)\)/.exec(type)?.[1]
  const whole = /^(?:numeric|decimal)\(\d+\)$/.test(type) || scale === '0'
  return whole ? i : i + 0.5
}

function textValue(type: string, name: string, i: number): string {
  const limit = Number(/\((\d+)\)/.exec(type)?.[1] ?? 0)
  const value = /email/i.test(name) ? ` User${i}@Example.COM ` : ` ${i} Mixed Case Value `
  return limit > 0 ? value.slice(0, limit) : value
}

/** A value of a date or a time type, or `NO_VALUE` when the type is not one of them. */
function temporalValue(type: string, i: number): unknown {
  const day = new Date(Date.UTC(2026, 0, 1 + (i % 365))).toISOString().slice(0, 10)
  if (/^(?:timestamp|datetime)/.test(type)) return `${day} 12:00:00`
  if (/^date/.test(type)) return day
  if (/^time/.test(type)) return '12:00:00'
  return NO_VALUE
}

/** A value of a type that has no scale or limit. */
function plainValue(type: string, i: number): unknown {
  if (/^uuid/.test(type)) return `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
  const temporal = temporalValue(type, i)
  if (temporal !== NO_VALUE) return temporal
  if (/^json/.test(type)) return JSON.stringify({ n: i })
  if (/^(?:bytea|blob|binary|varbinary)/.test(type)) return Buffer.from(`bytes ${i}`)
  return NO_VALUE
}

/**
 * A synthetic value for a column, from its type and the number of the row. It does not come
 * from a database. Text has spaces and capital letters, so `trim` and `lower` have work to do.
 */
export function fixtureValue(column: ColumnInfo, i: number, dialect: Dialect): unknown {
  const type = column.type.toLowerCase().trim()
  if (/\[\]$/.test(type)) return NO_VALUE
  if (/^(?:bool|tinyint\(1\))/.test(type)) return dialect === 'postgres' ? i % 2 === 0 : i % 2
  if (INTEGER_TYPE.test(type)) return i
  if (/^(?:numeric|decimal|real|double|float)/.test(type)) return numericValue(type, i)
  if (TEXT_TYPE.test(type) || type === '') return textValue(type, column.name, i)
  return plainValue(type, i)
}

/** The rows of a table: `count` rows, with the key from 1. Each fifth value of a nullable column is NULL. */
function fixtureRows(input: {
  table: TableInfo
  count: number
  dialect: Dialect
  fixed: readonly string[]
  notes: string[]
}): { columns: string[]; rows: unknown[][] } {
  const { table, count, dialect, fixed, notes } = input
  const required = new Set([...table.primaryKey, ...fixed])
  // The other table of a foreign key has no rows. A nullable column of the key gets NULL.
  const foreign = new Set(
    table.foreignKeys.flatMap(key => key.columns).filter(name => !fixed.includes(name)),
  )
  const columns: ColumnInfo[] = []
  for (const column of table.columns) {
    if (foreign.has(column.name)) {
      if (column.nullable) continue
      throw new ToolError(
        'no_fixture',
        `The column ${table.name}.${column.name} is NOT NULL and it has a foreign key. Give setupSql with no foreign key.`,
      )
    }
    if (fixtureValue(column, 1, dialect) !== NO_VALUE) columns.push(column)
    else if (column.nullable) {
      notes.push(
        `${table.name}.${column.name}: the type ${column.type} has no fixture value. The rows have NULL.`,
      )
    } else {
      throw new ToolError(
        'no_fixture',
        `The column ${table.name}.${column.name} is NOT NULL and its type ${column.type} has no fixture value.`,
      )
    }
  }
  const rows: unknown[][] = []
  for (let i = 1; i <= count; i++) {
    rows.push(
      columns.map((column, index) =>
        column.nullable && !required.has(column.name) && (i + index) % 5 === 0
          ? null
          : fixtureValue(column, i, dialect),
      ),
    )
  }
  return { columns: columns.map(column => column.name), rows }
}

async function insertRows(
  conn: Conn,
  table: string,
  fixture: { columns: string[]; rows: unknown[][] },
): Promise<void> {
  const q = (name: string): string => quoteName(name, conn.dialect)
  for (const row of fixture.rows) {
    const marks = row.map((_, index) => (conn.dialect === 'postgres' ? `$${index + 1}` : '?'))
    await conn.query(
      `INSERT INTO ${q(table)} (${fixture.columns.map(q).join(', ')}) VALUES (${marks.join(', ')})`,
      row,
    )
  }
}

/** A CREATE TABLE from the catalog of the app: the columns and the primary key. */
export function tableDdl(table: TableInfo, dialect: Dialect): string {
  const q = (name: string): string => quoteName(name, dialect)
  const columns = table.columns.map(
    column => `${q(column.name)} ${column.type}${column.nullable ? '' : ' NOT NULL'}`,
  )
  const key =
    table.primaryKey.length > 0 ? [`PRIMARY KEY (${table.primaryKey.map(q).join(', ')})`] : []
  return `CREATE TABLE ${q(table.name)} (${[...columns, ...key].join(', ')})`
}

/* ------------------------------------------------------------------------------------------
 * The run
 * ---------------------------------------------------------------------------------------- */

const run = (conn: Conn, statement: Statement, values: Record<string, unknown>) =>
  conn.query(
    statement.sql,
    statement.binds.map(name => values[name]),
  )

/** A hash of rows. The rows stay in the server. */
function hashRows(rows: unknown[]): string {
  const json = JSON.stringify(rows, (_key, value: unknown) => {
    if (typeof value === 'bigint') return value.toString()
    if (value instanceof Uint8Array) return Buffer.from(value).toString('hex')
    return value
  })
  return createHash('sha256').update(json).digest('hex')
}

const trace = (
  code: string,
  value: number | string | boolean,
  message: string,
  severity: ExplainFinding['severity'] = 'info',
): ExplainFinding => ({ code, severity, message, source: 'trace', rule: code, value })

const lockName = (mode: string): string =>
  mode
    .replace(/Lock$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toUpperCase()

/** The table locks of PostgreSQL, from weak to strong. */
const LOCK_ORDER = [
  'ACCESS SHARE',
  'ROW SHARE',
  'ROW EXCLUSIVE',
  'SHARE UPDATE EXCLUSIVE',
  'SHARE',
  'SHARE ROW EXCLUSIVE',
  'EXCLUSIVE',
  'ACCESS EXCLUSIVE',
]

/** The oid of the file of each table of the shadow schema. A rewrite gives a table a new file. */
async function fileNodes(conn: Conn): Promise<Map<string, string>> {
  const result = await conn.query(
    `SELECT c.relname, c.relfilenode FROM pg_catalog.pg_class c
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = current_schema() AND c.relkind = 'r'`,
  )
  return new Map(result.rows.map(row => [String(row.relname), String(row.relfilenode)]))
}

/**
 * Runs one statement of the expand step and measures it. On PostgreSQL the statement runs in
 * a transaction, so `pg_locks` shows the table locks that it took.
 */
async function measured(conn: Conn, sql: string, record: Explanation): Promise<Explanation> {
  const findings =
    conn.dialect === 'postgres'
      ? await measurePostgres(conn, sql, record)
      : await measureOther(conn, sql)
  return { ...record, findings: [...record.findings, ...findings] }
}

const roundMs = (from: number): number => Math.round((performance.now() - from) * 100) / 100

const durationFinding = (ms: number): ExplainFinding =>
  trace('measured_duration_ms', ms, `The statement took ${ms} ms on the shadow database.`)

/** SQLite and MySQL: the time and the number of rows that the statement changed. */
async function measureOther(conn: Conn, sql: string): Promise<ExplainFinding[]> {
  const started = performance.now()
  const result = await conn.query(sql)
  const findings = [durationFinding(roundMs(started))]
  if (result.affected > 0) {
    findings.push(
      trace(
        'measured_rows_changed',
        result.affected,
        `The statement changed ${result.affected} rows.`,
      ),
    )
  }
  return findings
}

/** The strongest lock of each table that the session holds. */
async function heldLocks(conn: Conn): Promise<{ table: string; level: string }[]> {
  const held = await conn.query(
    `SELECT c.relname, l.mode FROM pg_catalog.pg_locks l
     JOIN pg_catalog.pg_class c ON c.oid = l.relation
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE l.pid = pg_backend_pid() AND l.locktype = 'relation' AND l.granted
       AND n.nspname = current_schema() AND c.relkind = 'r'`,
  )
  // A session can hold more than one lock on a table. The strongest lock is the fact.
  const strongest = new Map<string, string>()
  for (const row of held.rows) {
    const table = String(row.relname)
    const level = lockName(String(row.mode))
    const now = strongest.get(table)
    if (now === undefined || LOCK_ORDER.indexOf(level) > LOCK_ORDER.indexOf(now)) {
      strongest.set(table, level)
    }
  }
  return [...strongest].map(([table, level]) => ({ table, level }))
}

/** Runs the statement in a transaction. It gives the time and the locks that it took. */
async function runInTransaction(
  conn: Conn,
  sql: string,
): Promise<{ ms: number; locks: { table: string; level: string }[] }> {
  await conn.query('BEGIN')
  try {
    const begun = performance.now()
    await conn.query(sql)
    const ms = roundMs(begun)
    const locks = await heldLocks(conn)
    await conn.query('COMMIT')
    return { ms, locks }
  } catch (error) {
    await conn.query('ROLLBACK')
    throw error
  }
}

function lockFindings(
  item: { table: string; level: string },
  record: Explanation,
): ExplainFinding[] {
  const findings = [
    trace(
      'measured_lock',
      item.level,
      `The statement took the ${item.level} lock on the table ${item.table}.`,
    ),
  ]
  if (
    record.table === item.table &&
    record.locks.source === 'rule' &&
    record.locks.level !== 'unknown' &&
    record.locks.level !== item.level
  ) {
    findings.push(
      trace(
        'rule_differs_from_trace',
        item.level,
        `The rule ${record.locks.rule} gives ${record.locks.level}. The shadow database took ${item.level}. The trace is the fact.`,
        'warning',
      ),
    )
  }
  return findings
}

function rewriteFindings(table: string, rewritten: boolean, record: Explanation): ExplainFinding[] {
  const findings = [
    trace(
      'measured_rewrite',
      rewritten,
      rewritten
        ? `The statement wrote the table ${table} again.`
        : `The statement did not write the table ${table} again.`,
    ),
  ]
  if (record.rewrite.value !== 'unknown' && record.rewrite.value !== rewritten) {
    findings.push(
      trace(
        'rule_differs_from_trace',
        rewritten,
        `The rule ${record.rewrite.rule} gives rewrite ${String(record.rewrite.value)}. The shadow database shows ${String(rewritten)}. The trace is the fact.`,
        'warning',
      ),
    )
  }
  return findings
}

/** PostgreSQL: the time, the lock of each table and whether the table was written again. */
async function measurePostgres(
  conn: Conn,
  sql: string,
  record: Explanation,
): Promise<ExplainFinding[]> {
  const before = await fileNodes(conn)
  const { ms, locks } = await runInTransaction(conn, sql)
  const after = await fileNodes(conn)
  const findings = [durationFinding(ms)]
  // Only a table that was there before the statement shows a lock that a query can wait for.
  for (const item of locks.filter(found => before.has(found.table))) {
    findings.push(...lockFindings(item, record))
  }
  for (const [table, node] of before) {
    const now = after.get(table)
    if (now === undefined || record.table !== table) continue
    findings.push(...rewriteFindings(table, now !== node, record))
  }
  return findings
}

const hookOf = (plan: Plan, direction: 'forward' | 'reverse'): string | null => {
  const transform = plan.transform[direction]
  return 'hook' in transform ? transform.hook : null
}

/**
 * `shadow_apply`: applies a plan to a throwaway database with synthetic rows. The steps are
 * up, the backfill, the forward diff, the backfill a second time, down, and up again.
 *
 * It runs only on `BENCHDOG_MIGRATE_SHADOW_URL`. On PostgreSQL it makes a schema
 * `bdm_shadow_<random>` and drops it at the end. On SQLite it uses a database in memory.
 * The database of the app gives only the definition of the source table, from its catalog.
 */
export async function shadowApplyTool(
  config: Config,
  args: { plan: string; setupSql?: string; rows?: number },
): Promise<ShadowResult> {
  const shadowUrl = checkShadowUrl(config)
  const compiled = compileAsSql(args.plan)
  if (!compiled.ok) return compiled
  const refused = refusePlan(compiled, shadowUrl)
  if (refused) return refused
  const { plan, dialect } = compiled
  const count = Math.max(1, Math.min(args.rows ?? 25, 1000))
  const needed =
    plan.shape === 'move_field' ? [plan.source.table, plan.target.table] : [plan.source.table]
  const notes: string[] = []
  const setup = await setupStatements({ config, args, compiled, needed, notes })
  if (!Array.isArray(setup)) return setup

  const state = await newRunState({ compiled, setup, count, needed, notes, shadowUrl })
  const steps = await runSteps(state)

  return {
    ok: steps.every(item => item.status === 'pass' || item.status === 'not_checked'),
    planId: plan.id,
    planHash: compiled.planHash,
    dialect,
    rows: count,
    steps,
    statements: state.traced,
    notChecked: notCheckedList(plan),
    notes,
  }
}

type Compiled = Extract<ReturnType<typeof compileAsSql>, { ok: true }>
type Failure = { ok: false; problems: PlanProblem[] }
type StepOutcome = string | { notChecked: string }

const refuse = (code: string, message: string): Failure => ({
  ok: false,
  problems: [{ code, message }],
})

/** The problem of a plan that shadow_apply cannot run on this shadow database, or null. */
function refusePlan(compiled: Compiled, shadowUrl: string): Failure | null {
  const { plan, dialect } = compiled
  if (plan.shape === 'cross_store') {
    return refuse(
      'unsupported',
      'shadow_apply does not run a cross_store plan. Its source is not a SQL table.',
    )
  }
  if (dialect === 'mysql') {
    return refuse(
      'unsupported',
      'shadow_apply runs on PostgreSQL and SQLite. It does not run on MySQL yet.',
    )
  }
  if (dialectOfUrl(shadowUrl) !== dialect) {
    return refuse(
      'store_mismatch',
      `The plan is for ${dialect}. The shadow database is ${dialectOfUrl(shadowUrl)}.`,
    )
  }
  return null
}

/** The definition of the tables: the SQL of the caller, or the catalog of the app. */
async function setupStatements(input: {
  config: Config
  args: { setupSql?: string }
  compiled: Compiled
  needed: string[]
  notes: string[]
}): Promise<string[] | Failure> {
  const { config, args, compiled, needed, notes } = input
  const { dialect } = compiled
  if (args.setupSql !== undefined) return splitSql(args.setupSql)
  if (!config.databaseUrl) {
    throw new ToolError(
      'no_table_definition',
      'Give setupSql with the CREATE TABLE of the source table, or set BENCHDOG_MIGRATE_DATABASE_URL.',
    )
  }
  if (dialectOfUrl(config.databaseUrl) !== dialect) {
    return refuse(
      'store_mismatch',
      `The plan is for ${dialect}. The database of the app is ${dialectOfUrl(config.databaseUrl)}. Give setupSql.`,
    )
  }
  const schema = await withMain(config, conn => inspectSchema(conn, needed))
  const missing = needed.filter(name => !schema.tables.some(table => table.name === name))
  if (missing.length > 0) {
    return {
      ok: false,
      problems: missing.map(name => ({
        code: 'source_table_missing',
        message: `The table ${name} is not in the database of the app. Give setupSql.`,
      })),
    }
  }
  notes.push(
    'The shadow tables have the columns and the primary key of the catalog of the app. They do not have its defaults, indexes, foreign keys, checks and triggers.',
  )
  return schema.tables.map(table => tableDdl(table, dialect))
}

/** What the run does not check. */
function notCheckedList(plan: Plan): string[] {
  const list = [
    'The contract migration: it needs the ledger and the cleanup_merged phase.',
    'The reverse transform: shadow_apply runs the forward direction only.',
  ]
  for (const direction of ['forward', 'reverse'] as const) {
    const hook = hookOf(plan, direction)
    if (hook) {
      list.push(
        `transform.${direction} is the hook ${hook}. A hook runs only in app code. The transform of this direction is not checked.`,
      )
    }
  }
  return list
}

async function newRunState(input: {
  compiled: Compiled
  setup: string[]
  count: number
  needed: string[]
  notes: string[]
  shadowUrl: string
}): Promise<RunState> {
  const { compiled, shadowUrl, ...rest } = input
  const postgres = compiled.dialect === 'postgres'
  const hookForward = hookOf(compiled.plan, 'forward')
  const records = explainMigration(compiled.up, { dialect: compiled.dialect }).statements
  return {
    ...rest,
    compiled,
    conn: postgres
      ? await openConn(shadowUrl, { readOnly: false })
      : // SQLite: a database in memory. The file of the shadow URL stays as it is.
        await openSqlite(':memory:', false),
    postgres,
    schemaName: `bdm_shadow_${randomBytes(6).toString('hex')}`,
    records,
    traced: records,
    hi: null,
    firstHash: '',
    hookForward,
    noForward: {
      notChecked: `transform.forward is the hook ${hookForward}. The shadow database cannot run a hook.`,
    },
  }
}

/** The state that the steps of one shadow run share. */
interface RunState {
  conn: Conn
  compiled: Compiled
  setup: string[]
  count: number
  needed: string[]
  notes: string[]
  postgres: boolean
  schemaName: string
  records: Explanation[]
  traced: Explanation[]
  /** The highest key of the synthetic rows. */
  hi: unknown
  firstHash: string
  hookForward: string | null
  noForward: { notChecked: string }
}

const quoteIn = (state: RunState, name: string): string => quoteName(name, state.compiled.dialect)

/** Runs each step in order. A step that fails makes the next steps skip, but cleanup runs. */
async function runSteps(state: RunState): Promise<ShadowStep[]> {
  const steps: ShadowStep[] = []
  let failed = false
  const step = async (name: ShadowStep['name'], fn: () => Promise<StepOutcome>): Promise<void> => {
    if (failed && name !== 'cleanup') {
      steps.push({ name, status: 'skipped', ms: 0, detail: 'A step before this one failed.' })
      return
    }
    const started = performance.now()
    try {
      const detail = await fn()
      const ms = Math.round((performance.now() - started) * 100) / 100
      if (typeof detail === 'string') steps.push({ name, status: 'pass', ms, detail })
      else steps.push({ name, status: 'not_checked', ms, detail: detail.notChecked })
    } catch (error) {
      failed = true
      steps.push({
        name,
        status: 'fail',
        ms: Math.round((performance.now() - started) * 100) / 100,
        detail: (error as Error).message,
      })
    }
  }
  try {
    for (const [name, fn] of STEP_TABLE) await step(name, () => fn(state))
  } finally {
    await step('cleanup', () => cleanupStep(state))
    await state.conn.close()
  }
  return steps
}

const unlessHook =
  (fn: (state: RunState) => Promise<string>) =>
  async (state: RunState): Promise<StepOutcome> =>
    state.hookForward ? state.noForward : fn(state)

async function setupStep(state: RunState): Promise<string> {
  const { conn, postgres, schemaName, needed } = state
  if (postgres) {
    await conn.query(`CREATE SCHEMA ${quoteIn(state, schemaName)}`)
    await conn.query(`SET search_path TO ${quoteIn(state, schemaName)}`)
    await conn.query("SET statement_timeout = '120s'")
  }
  for (const sql of state.setup) await conn.query(sql)
  const made = await inspectSchema(conn, needed)
  const missing = needed.filter(name => !made.tables.some(table => table.name === name))
  if (missing.length > 0) throw new Error(`The setup did not make the table ${missing.join(', ')}.`)
  return `${postgres ? `The schema ${schemaName}` : 'A SQLite database in memory'} has ${needed.join(' and ')}.`
}

async function fixturesStep(state: RunState): Promise<string> {
  const { conn, compiled, count, needed, notes } = state
  const { plan, dialect } = compiled
  const made = await inspectSchema(conn, needed)
  const key = plan.source.key ?? 'id'
  const source = made.tables.find(table => table.name === plan.source.table)!
  if (!source.columns.some(column => column.name === key)) {
    throw new Error(`The source table has no key column ${key}.`)
  }
  await insertRows(
    conn,
    source.name,
    fixtureRows({ table: source, count, dialect, fixed: [key], notes }),
  )
  if (plan.shape === 'move_field') {
    const target = made.tables.find(table => table.name === plan.target.table)!
    const joinKey = plan.target.joinKey ?? key
    await insertRows(
      conn,
      target.name,
      fixtureRows({ table: target, count, dialect, fixed: [joinKey], notes }),
    )
  }
  const max = await conn.query(
    `SELECT max(${quoteIn(state, key)}) AS hi FROM ${quoteIn(state, source.name)}`,
  )
  state.hi = max.rows[0]?.hi
  return `${count} synthetic rows in ${needed.join(' and ')}. The values come from the column types.`
}

async function upStep(state: RunState): Promise<string> {
  const { up } = state.compiled
  const done: Explanation[] = []
  for (const [index, sql] of up.entries()) {
    done.push(await measured(state.conn, sql, state.records[index]!))
  }
  state.traced = done
  return `${up.length} statements of the expand step.`
}

async function backfill(state: RunState): Promise<number> {
  const result = await run(state.conn, state.compiled.manifest.statements.backfillForwardFirst!, {
    hi: state.hi,
  })
  return result.affected
}

async function snapshot(state: RunState): Promise<string> {
  const rows = (
    await run(state.conn, state.compiled.manifest.statements.selectRangeFirst!, { hi: state.hi })
  ).rows
  return hashRows(rows)
}

async function backfillStep(state: RunState): Promise<string> {
  const changed = await backfill(state)
  state.firstHash = await snapshot(state)
  return `The backfill statement changed ${changed} rows.`
}

async function forwardDiffStep(state: RunState): Promise<string> {
  const { statements } = state.compiled.manifest
  const n = Number(
    (await run(state.conn, statements.diffForwardFirst!, { hi: state.hi })).rows[0]?.n,
  )
  if (n !== 0) {
    throw new Error(
      `${n} rows differ from the forward transform after the backfill. The expected number is 0.`,
    )
  }
  return 'No row differs from the forward transform.'
}

async function invariantsStep(state: RunState): Promise<string> {
  const { manifest } = state.compiled
  const names = manifest.invariants.map(invariant => invariant.name)
  if (names.length === 0) return 'The plan has no invariant.'
  for (const name of names) {
    const n = Number((await run(state.conn, manifest.statements[name]!, {})).rows[0]?.n)
    if (n !== 0) {
      const expr = manifest.invariants.find(invariant => invariant.name === name)?.expr
      throw new Error(`${n} synthetic rows break the invariant ${expr}.`)
    }
  }
  return `${names.length} invariants hold for the synthetic rows.`
}

async function backfillAgainStep(state: RunState): Promise<string> {
  await backfill(state)
  if ((await snapshot(state)) !== state.firstHash) {
    throw new Error(
      'The second run of the backfill changed a value. The backfill is not idempotent.',
    )
  }
  return 'The second run of the backfill changed no value. The backfill is idempotent.'
}

/** The down step must remove the target table, or the target columns and the sync trigger. */
async function downStep(state: RunState): Promise<string> {
  const { plan, manifest, down } = state.compiled
  for (const sql of down) await state.conn.query(sql)
  const after = await inspectSchema(state.conn, [plan.target.table])
  const table = after.tables[0]
  if (plan.shape === 'table_rewrite') {
    if (table) throw new Error(`The table ${plan.target.table} is there after the down step.`)
  } else {
    const left = plan.target.columns.filter(column =>
      table?.columns.some(found => found.name === column.name),
    )
    if (left.length > 0) {
      throw new Error(
        `The column ${left.map(column => column.name).join(', ')} is there after the down step.`,
      )
    }
    if ((table?.triggers.length ?? 0) > 0 && manifest.triggers) {
      throw new Error('A sync trigger is there after the down step.')
    }
  }
  return `${down.length} statements. The ${plan.shape === 'table_rewrite' ? 'target table is' : 'target columns are'} gone.`
}

async function upAgainStep(state: RunState): Promise<string> {
  const { up } = state.compiled
  for (const sql of up) await state.conn.query(sql)
  return `${up.length} statements of the expand step, a second time.`
}

async function cleanupStep(state: RunState): Promise<string> {
  if (state.postgres) {
    await state.conn.query('RESET search_path')
    await state.conn.query(`DROP SCHEMA IF EXISTS ${quoteIn(state, state.schemaName)} CASCADE`)
    return `The schema ${state.schemaName} is gone.`
  }
  return 'The database in memory is gone.'
}

/** The steps of a run, in order. Cleanup is not here: it always runs last. */
const STEP_TABLE: [ShadowStep['name'], (state: RunState) => Promise<StepOutcome>][] = [
  ['setup', setupStep],
  ['fixtures', fixturesStep],
  ['up', upStep],
  ['backfill', unlessHook(backfillStep)],
  ['forward_diff', unlessHook(forwardDiffStep)],
  ['invariants', unlessHook(invariantsStep)],
  ['backfill_again', unlessHook(backfillAgainStep)],
  ['down', downStep],
  ['up_again', upAgainStep],
]
