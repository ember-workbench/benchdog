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

/**
 * A synthetic value for a column, from its type and the number of the row. It does not come
 * from a database. Text has spaces and capital letters, so `trim` and `lower` have work to do.
 */
export function fixtureValue(column: ColumnInfo, i: number, dialect: Dialect): unknown {
  const type = column.type.toLowerCase().trim()
  if (/\[\]$/.test(type)) return NO_VALUE
  if (/^(?:bool|tinyint\(1\))/.test(type)) return dialect === 'postgres' ? i % 2 === 0 : i % 2
  if (/^(?:(?:small|big|tiny|medium)?int|integer|int[248]\b|(?:small|big)?serial)/.test(type))
    return i
  if (/^(?:numeric|decimal|real|double|float)/.test(type)) {
    const scale = /^(?:numeric|decimal)\(\d+\s*,\s*(\d+)\)/.exec(type)?.[1]
    const whole = /^(?:numeric|decimal)\(\d+\)$/.test(type) || scale === '0'
    return whole ? i : i + 0.5
  }
  if (
    /^(?:character varying|varchar|character|char|bpchar|nvarchar|text|citext|string|clob)/.test(
      type,
    ) ||
    type === ''
  ) {
    const limit = Number(/\((\d+)\)/.exec(type)?.[1] ?? 0)
    const value = /email/i.test(column.name) ? ` User${i}@Example.COM ` : ` ${i} Mixed Case Value `
    return limit > 0 ? value.slice(0, limit) : value
  }
  if (/^uuid/.test(type)) return `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
  const day = new Date(Date.UTC(2026, 0, 1 + (i % 365))).toISOString().slice(0, 10)
  if (/^(?:timestamp|datetime)/.test(type)) return `${day} 12:00:00`
  if (/^date/.test(type)) return day
  if (/^time/.test(type)) return '12:00:00'
  if (/^json/.test(type)) return JSON.stringify({ n: i })
  if (/^(?:bytea|blob|binary|varbinary)/.test(type)) return Buffer.from(`bytes ${i}`)
  return NO_VALUE
}

/** The rows of a table: `count` rows, with the key from 1. Each fifth value of a nullable column is NULL. */
function fixtureRows(
  table: TableInfo,
  count: number,
  dialect: Dialect,
  fixed: readonly string[],
  notes: string[],
): { columns: string[]; rows: unknown[][] } {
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
  const findings: ExplainFinding[] = []
  const started = performance.now()
  if (conn.dialect !== 'postgres') {
    const result = await conn.query(sql)
    const ms = Math.round((performance.now() - started) * 100) / 100
    findings.push(
      trace('measured_duration_ms', ms, `The statement took ${ms} ms on the shadow database.`),
    )
    if (result.affected > 0) {
      findings.push(
        trace(
          'measured_rows_changed',
          result.affected,
          `The statement changed ${result.affected} rows.`,
        ),
      )
    }
    return { ...record, findings: [...record.findings, ...findings] }
  }
  const before = await fileNodes(conn)
  await conn.query('BEGIN')
  let locks: { table: string; level: string }[]
  let ms: number
  try {
    const begun = performance.now()
    await conn.query(sql)
    ms = Math.round((performance.now() - begun) * 100) / 100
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
    locks = [...strongest].map(([table, level]) => ({ table, level }))
    await conn.query('COMMIT')
  } catch (error) {
    await conn.query('ROLLBACK')
    throw error
  }
  const after = await fileNodes(conn)
  findings.push(
    trace('measured_duration_ms', ms, `The statement took ${ms} ms on the shadow database.`),
  )
  // Only a table that was there before the statement shows a lock that a query can wait for.
  for (const item of locks.filter(found => before.has(found.table))) {
    findings.push(
      trace(
        'measured_lock',
        item.level,
        `The statement took the ${item.level} lock on the table ${item.table}.`,
      ),
    )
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
  }
  for (const [table, node] of before) {
    const now = after.get(table)
    if (now === undefined) continue
    const rewritten = now !== node
    if (record.table === table) {
      findings.push(
        trace(
          'measured_rewrite',
          rewritten,
          rewritten
            ? `The statement wrote the table ${table} again.`
            : `The statement did not write the table ${table} again.`,
        ),
      )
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
    }
  }
  return { ...record, findings: [...record.findings, ...findings] }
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
  const { plan, manifest, planHash, dialect, up, down } = compiled
  if (plan.shape === 'cross_store') {
    return {
      ok: false,
      problems: [
        {
          code: 'unsupported',
          message: 'shadow_apply does not run a cross_store plan. Its source is not a SQL table.',
        },
      ],
    }
  }
  if (dialect === 'mysql') {
    return {
      ok: false,
      problems: [
        {
          code: 'unsupported',
          message: 'shadow_apply runs on PostgreSQL and SQLite. It does not run on MySQL yet.',
        },
      ],
    }
  }
  if (dialectOfUrl(shadowUrl) !== dialect) {
    return {
      ok: false,
      problems: [
        {
          code: 'store_mismatch',
          message: `The plan is for ${dialect}. The shadow database is ${dialectOfUrl(shadowUrl)}.`,
        },
      ],
    }
  }
  const count = Math.max(1, Math.min(args.rows ?? 25, 1000))
  const needed =
    plan.shape === 'move_field' ? [plan.source.table, plan.target.table] : [plan.source.table]

  // The definition of the tables: the SQL of the caller, or the catalog of the app.
  let setup: string[]
  const notes: string[] = []
  if (args.setupSql !== undefined) setup = splitSql(args.setupSql)
  else if (config.databaseUrl) {
    if (dialectOfUrl(config.databaseUrl) !== dialect) {
      return {
        ok: false,
        problems: [
          {
            code: 'store_mismatch',
            message: `The plan is for ${dialect}. The database of the app is ${dialectOfUrl(config.databaseUrl)}. Give setupSql.`,
          },
        ],
      }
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
    setup = schema.tables.map(table => tableDdl(table, dialect))
    notes.push(
      'The shadow tables have the columns and the primary key of the catalog of the app. They do not have its defaults, indexes, foreign keys, checks and triggers.',
    )
  } else {
    throw new ToolError(
      'no_table_definition',
      'Give setupSql with the CREATE TABLE of the source table, or set BENCHDOG_MIGRATE_DATABASE_URL.',
    )
  }

  const notChecked: string[] = [
    'The contract migration: it needs the ledger and the cleanup_merged phase.',
    'The reverse transform: shadow_apply runs the forward direction only.',
  ]
  for (const direction of ['forward', 'reverse'] as const) {
    const hook = hookOf(plan, direction)
    if (hook) {
      notChecked.push(
        `transform.${direction} is the hook ${hook}. A hook runs only in app code. The transform of this direction is not checked.`,
      )
    }
  }

  const steps: ShadowStep[] = []
  let failed = false
  const step = async (
    name: ShadowStep['name'],
    fn: () => Promise<string | { notChecked: string }>,
  ): Promise<void> => {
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

  const postgres = dialect === 'postgres'
  const schemaName = `bdm_shadow_${randomBytes(6).toString('hex')}`
  // SQLite: a database in memory. The file of the shadow URL stays as it is.
  const conn = postgres
    ? await openConn(shadowUrl, { readOnly: false })
    : await openSqlite(':memory:', false)
  const q = (name: string): string => quoteName(name, dialect)
  const statements = manifest.statements
  const records = explainMigration(up, { dialect }).statements
  let traced: Explanation[] = records
  let hi: unknown = null
  let firstHash = ''
  const hookForward = hookOf(plan, 'forward')
  const noForward = {
    notChecked: `transform.forward is the hook ${hookForward}. The shadow database cannot run a hook.`,
  }

  try {
    await step('setup', async () => {
      if (postgres) {
        await conn.query(`CREATE SCHEMA ${q(schemaName)}`)
        await conn.query(`SET search_path TO ${q(schemaName)}`)
        await conn.query("SET statement_timeout = '120s'")
      }
      for (const sql of setup) await conn.query(sql)
      const made = await inspectSchema(conn, needed)
      const missing = needed.filter(name => !made.tables.some(table => table.name === name))
      if (missing.length > 0)
        throw new Error(`The setup did not make the table ${missing.join(', ')}.`)
      return `${postgres ? `The schema ${schemaName}` : 'A SQLite database in memory'} has ${needed.join(' and ')}.`
    })

    await step('fixtures', async () => {
      const made = await inspectSchema(conn, needed)
      const key = plan.source.key ?? 'id'
      const source = made.tables.find(table => table.name === plan.source.table)!
      if (!source.columns.some(column => column.name === key)) {
        throw new Error(`The source table has no key column ${key}.`)
      }
      await insertRows(conn, source.name, fixtureRows(source, count, dialect, [key], notes))
      if (plan.shape === 'move_field') {
        const target = made.tables.find(table => table.name === plan.target.table)!
        const joinKey = plan.target.joinKey ?? key
        await insertRows(conn, target.name, fixtureRows(target, count, dialect, [joinKey], notes))
      }
      const max = await conn.query(`SELECT max(${q(key)}) AS hi FROM ${q(source.name)}`)
      hi = max.rows[0]?.hi
      return `${count} synthetic rows in ${needed.join(' and ')}. The values come from the column types.`
    })

    await step('up', async () => {
      const done: Explanation[] = []
      for (const [index, sql] of up.entries()) done.push(await measured(conn, sql, records[index]!))
      traced = done
      return `${up.length} statements of the expand step.`
    })

    const backfill = async (): Promise<number> => {
      const result = await run(conn, statements.backfillForwardFirst!, { hi })
      return result.affected
    }
    const snapshot = async (): Promise<string> =>
      hashRows((await run(conn, statements.selectRangeFirst!, { hi })).rows)

    await step('backfill', async () => {
      if (hookForward) return noForward
      const changed = await backfill()
      firstHash = await snapshot()
      return `The backfill statement changed ${changed} rows.`
    })

    await step('forward_diff', async () => {
      if (hookForward) return noForward
      const n = Number((await run(conn, statements.diffForwardFirst!, { hi })).rows[0]?.n)
      if (n !== 0)
        throw new Error(
          `${n} rows differ from the forward transform after the backfill. The expected number is 0.`,
        )
      return 'No row differs from the forward transform.'
    })

    await step('invariants', async () => {
      if (hookForward) return noForward
      const names = manifest.invariants.map(invariant => invariant.name)
      if (names.length === 0) return 'The plan has no invariant.'
      for (const name of names) {
        const n = Number((await run(conn, statements[name]!, {})).rows[0]?.n)
        if (n !== 0) {
          const expr = manifest.invariants.find(invariant => invariant.name === name)?.expr
          throw new Error(`${n} synthetic rows break the invariant ${expr}.`)
        }
      }
      return `${names.length} invariants hold for the synthetic rows.`
    })

    await step('backfill_again', async () => {
      if (hookForward) return noForward
      await backfill()
      if ((await snapshot()) !== firstHash) {
        throw new Error(
          'The second run of the backfill changed a value. The backfill is not idempotent.',
        )
      }
      return 'The second run of the backfill changed no value. The backfill is idempotent.'
    })

    await step('down', async () => {
      for (const sql of down) await conn.query(sql)
      const after = await inspectSchema(conn, [plan.target.table])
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
    })

    await step('up_again', async () => {
      for (const sql of up) await conn.query(sql)
      return `${up.length} statements of the expand step, a second time.`
    })
  } finally {
    await step('cleanup', async () => {
      if (postgres) {
        await conn.query('RESET search_path')
        await conn.query(`DROP SCHEMA IF EXISTS ${q(schemaName)} CASCADE`)
        return `The schema ${schemaName} is gone.`
      }
      return 'The database in memory is gone.'
    })
    await conn.close()
  }

  return {
    ok: steps.every(item => item.status === 'pass' || item.status === 'not_checked'),
    planId: plan.id,
    planHash,
    dialect,
    rows: count,
    steps,
    statements: traced,
    notChecked,
    notes,
  }
}
