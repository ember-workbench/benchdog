import { ExprError, quoteName, renderExpr } from '../expr.js'
import type { Dialect, Expr } from '../expr.js'
import type { Plan } from '../types.js'
import type { PlanExpressions } from './load.js'
import { statement } from './statements.js'
import type { Statement, StatementOptions } from './statements.js'

/** The column of the target table that has the key of the source row. */
export function linkOf(plan: Plan): string {
  const key = plan.source.key ?? 'id'
  return plan.shape === 'move_field' ? (plan.target.joinKey ?? key) : (plan.target.key ?? key)
}

/**
 * The name of a target column in a row that has the two sides. A source column and a target
 * column can have the same name, so the target columns have a prefix.
 */
export const targetAlias = (column: string): string => `bdm_new_${column}`

const distinct = (dialect: Dialect, left: string, right: string): string => {
  if (dialect === 'mysql') return `(NOT (${left} <=> ${right}))`
  if (dialect === 'sqlite') return `(${left} IS NOT ${right})`
  return `(${left} IS DISTINCT FROM ${right})`
}

type P = (name: string) => string

/** The names and the text parts that the statements of the two sides share. */
interface Two {
  dialect: Dialect
  q: (name: string) => string
  rewrite: boolean
  keyName: string
  /** The source table, the target table, the key and the link column. */
  S: string
  T: string
  key: string
  link: string
  sources: readonly string[]
  targets: readonly string[]
  sKey: string
  tKey: string
  /** The target rows, with the link column under the name of the key. */
  tSide: string
  sSide: string
  all: string
  lock: string
  percentEscape: boolean
  make: (name: string, build: (p: P) => string) => void
}

const range = (p: P, first: boolean, column: string): string =>
  first ? `${column} <= ${p('hi')}` : `${column} > ${p('lo')} AND ${column} <= ${p('hi')}`

/** The row lock of a select, for the dialect. PostgreSQL does not lock the nullable side. */
function selectLock(dialect: Dialect, q: (name: string) => string): string {
  if (dialect === 'sqlite') return ''
  return dialect === 'postgres' ? ` FOR UPDATE OF ${q('s')}` : ' FOR UPDATE'
}

function twoContext(plan: Plan, options: StatementOptions, out: Record<string, Statement>): Two {
  const { dialect } = options
  const q = (name: string): string => quoteName(name, dialect)
  const rewrite = plan.shape === 'table_rewrite'
  const S = q(plan.source.table)
  const T = q(plan.target.table)
  const keyName = plan.source.key ?? 'id'
  const key = q(keyName)
  const link = q(linkOf(plan))
  const sources = plan.source.columns
  const targets = plan.target.columns.map(column => column.name)
  if (targets.includes(keyName) || sources.includes(keyName)) {
    throw new ExprError('expr_column', `"${keyName}" is the key. It cannot be a column of a side.`)
  }
  const sKey = `${q('s')}.${key}`
  return {
    dialect,
    q,
    rewrite,
    keyName,
    S,
    T,
    key,
    link,
    sources,
    targets,
    sKey,
    tKey: `${q('t')}.${key}`,
    tSide: `(SELECT ${link} AS ${key}, ${targets.map(q).join(', ')} FROM ${T}) AS ${q('t')}`,
    sSide: `${S} AS ${q('s')}`,
    all: [
      `${sKey} AS ${key}`,
      ...sources.map(name => `${q('s')}.${q(name)} AS ${q(name)}`),
      ...targets.map(name => `${q('t')}.${q(name)} AS ${q(targetAlias(name))}`),
    ].join(', '),
    lock: selectLock(dialect, q),
    percentEscape: options.paramStyle === 'format',
    make: (name, build) => {
      out[name] = statement(options, build)
    },
  }
}

const both = (c: Two, join: 'JOIN' | 'LEFT JOIN'): string =>
  `${c.sSide} ${join} ${c.tSide} ON ${c.tKey} = ${c.sKey}`

/** An expression over the rows of `s` (the source) or of `t` (the target, with the key). */
const render = (c: Two, e: Expr, columns: readonly string[], side: 's' | 't'): string =>
  renderExpr(e, {
    dialect: c.dialect,
    columns: [...columns, c.keyName],
    qualifier: side,
    percentEscape: c.percentEscape,
  })

/** The statements that read the two sides: the ranges, the counts and the selects. */
function readStatements(c: Two): void {
  const { make, S, key, sKey } = c
  make(
    'rangeEndFirst',
    p =>
      `SELECT max(k) AS hi FROM (SELECT ${key} AS k FROM ${S} ORDER BY ${key} LIMIT ${p('limit')}) AS page`,
  )
  make(
    'rangeEnd',
    p =>
      `SELECT max(k) AS hi FROM (SELECT ${key} AS k FROM ${S} WHERE ${key} > ${p('lo')} ORDER BY ${key} LIMIT ${p('limit')}) AS page`,
  )
  make('total', () => `SELECT count(*) AS n FROM ${S}`)
  make('remaining', p => `SELECT count(*) AS n FROM ${S} WHERE ${key} > ${p('lo')}`)
  for (const first of [true, false]) {
    const suffix = first ? 'First' : ''
    make(
      `selectRange${suffix}`,
      p =>
        `SELECT ${c.all} FROM ${both(c, 'LEFT JOIN')} WHERE ${range(p, first, sKey)} ORDER BY ${sKey}`,
    )
    make(
      `lockRange${suffix}`,
      p =>
        `SELECT ${c.all} FROM ${both(c, 'LEFT JOIN')} WHERE ${range(p, first, sKey)} ORDER BY ${sKey}${c.lock}`,
    )
  }
  make('selectKey', p => `SELECT ${c.all} FROM ${both(c, 'LEFT JOIN')} WHERE ${sKey} = ${p('key')}`)
  make(
    'lockKey',
    p => `SELECT ${c.all} FROM ${both(c, 'LEFT JOIN')} WHERE ${sKey} = ${p('key')}${c.lock}`,
  )
}

/** The end of an insert that changes the row when the key is there. */
function upsert(c: Two, columns: readonly string[]): string {
  const { q } = c
  if (c.dialect === 'mysql') {
    return `ON DUPLICATE KEY UPDATE ${columns.map(name => `${q(name)} = VALUES(${q(name)})`).join(', ')}`
  }
  return `ON CONFLICT (${c.link}) DO UPDATE SET ${columns.map(name => `${q(name)} = excluded.${q(name)}`).join(', ')}`
}

/** The write of the values of a hook, on each side. */
function writeStatements(c: Two): void {
  const { make, q, S, T, key, link, sKey, sources, targets } = c
  // A source row that is not there gets no target row: a deleted row does not come back.
  make('writeTarget', p =>
    c.rewrite
      ? `INSERT INTO ${T} (${link}, ${targets.map(q).join(', ')}) ` +
        `SELECT ${sKey}, ${targets.map(name => p(name)).join(', ')} FROM ${c.sSide} WHERE ${sKey} = ${p('key')} ` +
        upsert(c, targets)
      : `UPDATE ${T} SET ${targets.map(name => `${q(name)} = ${p(name)}`).join(', ')} WHERE ${link} = ${p('key')}`,
  )
  make(
    'writeSource',
    p =>
      `UPDATE ${S} SET ${sources.map(name => `${q(name)} = ${p(name)}`).join(', ')} WHERE ${key} = ${p('key')}`,
  )
}

/** An update of one table from the rows of the other table, with the alias `s` or `t`. */
interface UpdateFrom {
  table: string
  tableKey: string
  from: string
  side: 's' | 't'
  set: readonly (readonly [string, string])[]
  where: string
}

function updateFrom(c: Two, spec: UpdateFrom): string {
  const { table, tableKey, from, side, set, where } = spec
  const other = `${c.q(side)}.${c.key}`
  if (c.dialect === 'mysql') {
    return (
      `UPDATE ${table} JOIN ${from} ON ${table}.${tableKey} = ${other} ` +
      `SET ${set.map(([column, sql]) => `${table}.${column} = ${sql}`).join(', ')} WHERE ${where}`
    )
  }
  return (
    `UPDATE ${table} SET ${set.map(([column, sql]) => `${column} = ${sql}`).join(', ')} ` +
    `FROM ${from} WHERE ${table}.${tableKey} = ${other} AND ${where}`
  )
}

/** The SQL of each assignment: the column, and the expression over the other side. */
interface Assignments {
  exprs: Record<string, Expr>
  reads: readonly string[]
  writes: readonly string[]
  side: 's' | 't'
}

function rendered(c: Two, spec: Assignments): (readonly [string, string])[] {
  return spec.writes.map(column => {
    const e = spec.exprs[column]
    if (!e) throw new ExprError('expr_column', `no expression for "${column}"`)
    return [c.q(column), render(c, e, spec.reads, spec.side)] as const
  })
}

/** The three diff statements of one direction, for the range that starts at the first row or not. */
function diffStatements(c: Two, diff: Diff, first: boolean): void {
  const { make, sKey } = c
  const { direction, join, differs } = diff
  const suffix = first ? 'First' : ''
  const where = (p: P): string => `${range(p, first, sKey)} AND (${differs})`
  make(`diff${direction}${suffix}`, p => `SELECT count(*) AS n FROM ${join} WHERE ${where(p)}`)
  make(
    `diff${direction}Rows${suffix}`,
    p => `SELECT ${c.all} FROM ${join} WHERE ${where(p)} ORDER BY ${sKey}`,
  )
  make(
    `diff${direction}Keys${suffix}`,
    p => `SELECT ${sKey} AS k FROM ${join} WHERE ${where(p)} ORDER BY ${sKey} LIMIT 20`,
  )
}

/** The diff of one direction: the join of the two sides, and the test of a row that differs. */
interface Diff {
  direction: 'Forward' | 'Reverse'
  join: string
  differs: string
}

/** The statements from the source to the target: the sync, the backfill and the diff. */
function forwardStatements(c: Two, forward: Record<string, Expr>): void {
  const { make, q, T, link, sKey, tKey, targets } = c
  const set = rendered(c, { exprs: forward, reads: c.sources, writes: targets, side: 's' })
  const write = (where: string): string =>
    c.rewrite
      ? `INSERT INTO ${T} (${link}, ${targets.map(q).join(', ')}) ` +
        `SELECT ${sKey}, ${set.map(([, sql]) => sql).join(', ')} FROM ${c.sSide} WHERE ${where} ` +
        upsert(c, targets)
      : updateFrom(c, { table: T, tableKey: link, from: c.sSide, side: 's', set, where })
  // The target row is absent, or it is not the transform of the source row.
  const differs = [
    ...(c.rewrite ? [`${tKey} IS NULL`] : []),
    ...set.map(([column, sql]) => distinct(c.dialect, `${q('t')}.${column}`, sql)),
  ].join(' OR ')
  const diff: Diff = {
    direction: 'Forward',
    join: both(c, c.rewrite ? 'LEFT JOIN' : 'JOIN'),
    differs,
  }
  make('syncForward', p => write(`${sKey} = ${p('key')}`))
  for (const first of [true, false]) {
    make(`backfillForward${first ? 'First' : ''}`, p => write(range(p, first, sKey)))
    diffStatements(c, diff, first)
  }
}

/** The statements from the target to the source: the sync, the backfill and the diff. */
function reverseStatements(c: Two, reverse: Record<string, Expr>): void {
  const { make, S, key, tKey, tSide } = c
  const set = rendered(c, { exprs: reverse, reads: c.targets, writes: c.sources, side: 't' })
  const differs = set
    .map(([column, sql]) => distinct(c.dialect, `${c.q('s')}.${column}`, sql))
    .join(' OR ')
  const update = (where: string): string =>
    updateFrom(c, { table: S, tableKey: key, from: tSide, side: 't', set, where })
  const diff: Diff = { direction: 'Reverse', join: both(c, 'JOIN'), differs }
  make('syncReverse', p => update(`${tKey} = ${p('key')}`))
  for (const first of [true, false]) {
    make(`backfillReverse${first ? 'First' : ''}`, p => update(range(p, first, tKey)))
    diffStatements(c, diff, first)
  }
}

/** The statements that only a `table_rewrite` plan has: the deletes and the orphans. */
function rewriteStatements(c: Two): void {
  const { make, S, T, key, link } = c
  // A delete goes to the other table in the transaction of the app.
  make('deleteTarget', p => `DELETE FROM ${T} WHERE ${link} = ${p('key')}`)
  make('deleteSource', p => `DELETE FROM ${S} WHERE ${key} = ${p('key')}`)
  const orphan = `NOT EXISTS (SELECT 1 FROM ${S} WHERE ${S}.${key} = ${T}.${link})`
  make('orphans', () => `SELECT count(*) AS n FROM ${T} WHERE ${orphan}`)
  make(
    'orphanKeys',
    () => `SELECT ${link} AS k FROM ${T} WHERE ${orphan} ORDER BY ${link} LIMIT 20`,
  )
  make('deleteOrphans', () => `DELETE FROM ${T} WHERE ${orphan}`)
}

/** An invariant of a plan with two tables reads the new side: the target columns and the key. */
function invariantStatements(c: Two, expressions: PlanExpressions): void {
  expressions.invariants.forEach((e, index) => {
    const sql = render(c, e, c.targets, 't')
    c.make(`invariant${index + 1}`, () => `SELECT count(*) AS n FROM ${c.tSide} WHERE NOT ${sql}`)
    c.make(
      `invariant${index + 1}Keys`,
      () => `SELECT ${c.tKey} AS k FROM ${c.tSide} WHERE NOT ${sql} ORDER BY ${c.tKey} LIMIT 20`,
    )
  })
}

/**
 * The statements of a plan with two tables: `move_field` and `table_rewrite`. The names and
 * the parameters are the same as for a same-table plan, so one runtime runs each shape.
 *
 * - `move_field`: the target table is there. Each target row has the key of its source row in
 *   the join key. A source row with no target row is not a part of the migration.
 * - `table_rewrite`: the expand step makes the target table. Each source row has one target
 *   row with the same key. A target row with no source row is an orphan.
 *
 * In a row with the two sides, a target column has the name `bdm_new_<column>`.
 */
export function twoTableStatements(
  plan: Plan,
  expressions: PlanExpressions,
  options: StatementOptions,
): Record<string, Statement> {
  const out: Record<string, Statement> = {}
  const c = twoContext(plan, options, out)
  readStatements(c)
  writeStatements(c)
  const { forward, reverse } = expressions
  if (forward) forwardStatements(c, forward)
  if (reverse) reverseStatements(c, reverse)
  if (c.rewrite) rewriteStatements(c)
  invariantStatements(c, expressions)
  return out
}
