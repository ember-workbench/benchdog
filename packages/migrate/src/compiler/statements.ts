import { ExprError, quoteName, renderExpr } from '../expr.js'
import type { Dialect, Expr } from '../expr.js'
import type { Plan } from '../types.js'
import type { PlanExpressions } from './load.js'

/** One SQL statement and the names of its parameters, in order. */
export interface Statement {
  sql: string
  binds: string[]
}

/** How the driver of the host writes a parameter. */
export type ParamStyle = 'numbered' | 'question' | 'format'

export interface StatementOptions {
  dialect: Dialect
  paramStyle: ParamStyle
}

/** Builds one statement. `p(name)` adds a parameter and gives its placeholder. */
export function statement(
  options: StatementOptions,
  build: (p: (name: string) => string) => string,
): Statement {
  const binds: string[] = []
  const p = (name: string): string => {
    binds.push(name)
    if (options.paramStyle === 'numbered') return `$${binds.length}`
    return options.paramStyle === 'format' ? '%s' : '?'
  }
  return { sql: build(p), binds }
}

const distinct = (dialect: Dialect, left: string, right: string): string => {
  if (dialect === 'mysql') return `(NOT (${left} <=> ${right}))`
  if (dialect === 'sqlite') return `(${left} IS NOT ${right})`
  return `(${left} IS DISTINCT FROM ${right})`
}

/**
 * The statements of a same-table plan. The compiler writes them one time, and each runtime
 * runs them with its own driver. A statement with `First` in its name starts at the first row.
 */
export function sameTableStatements(
  plan: Plan,
  expressions: PlanExpressions,
  options: StatementOptions,
): Record<string, Statement> {
  const c = sameContext(plan, options)
  const sources = plan.source.columns
  const targets = plan.target.columns.map(column => column.name)
  rangeStatements(c)
  writeStatements(c, sources, targets)
  // The key is a column that each side can read.
  const keyName = plan.source.key ?? 'id'
  directionStatements(c, 'Forward', {
    exprs: expressions.forward,
    reads: [...sources, keyName],
    writes: targets,
  })
  directionStatements(c, 'Reverse', {
    exprs: expressions.reverse,
    reads: [...targets, keyName],
    writes: sources,
  })
  expressions.invariants.forEach((e, index) => {
    const sql = render(c, e, [...sources, ...targets, keyName])
    make(c, `invariant${index + 1}`, () => `SELECT count(*) AS n FROM ${c.table} WHERE NOT ${sql}`)
    make(
      c,
      `invariant${index + 1}Keys`,
      () => `SELECT ${c.key} AS k FROM ${c.table} WHERE NOT ${sql} ORDER BY ${c.key} LIMIT 20`,
    )
  })
  return c.out
}

type Build = (p: (name: string) => string) => string

/** The names and the output that the statements of a same-table plan share. */
interface Same {
  options: StatementOptions
  q: (name: string) => string
  table: string
  key: string
  /** The key, the old columns and the new columns, quoted. */
  all: string
  out: Record<string, Statement>
}

function sameContext(plan: Plan, options: StatementOptions): Same {
  const { dialect } = options
  const q = (name: string): string => quoteName(name, dialect)
  const table = q(plan.source.table)
  const key = q(plan.source.key ?? 'id')
  const sources = plan.source.columns
  const targets = plan.target.columns.map(column => column.name)
  const all = [key, ...sources.map(q), ...targets.map(q)]
  return { options, q, table, key, all: all.join(', '), out: {} }
}

const make = (c: Same, name: string, build: Build): void => {
  c.out[name] = statement(c.options, build)
}

const render = (c: Same, e: Expr, columns: readonly string[]): string =>
  renderExpr(e, {
    dialect: c.options.dialect,
    columns,
    percentEscape: c.options.paramStyle === 'format',
  })

const range = (c: Same, p: (name: string) => string, first: boolean): string =>
  first ? `${c.key} <= ${p('hi')}` : `${c.key} > ${p('lo')} AND ${c.key} <= ${p('hi')}`

const lockSuffix = (c: Same): string => (c.options.dialect === 'sqlite' ? '' : ' FOR UPDATE')

/** The statements that find a range of keys, count the rows and read them. */
function rangeStatements(c: Same): void {
  const { table, key, all } = c
  make(
    c,
    'rangeEndFirst',
    p =>
      `SELECT max(k) AS hi FROM (SELECT ${key} AS k FROM ${table} ORDER BY ${key} LIMIT ${p('limit')}) AS page`,
  )
  make(
    c,
    'rangeEnd',
    p =>
      `SELECT max(k) AS hi FROM (SELECT ${key} AS k FROM ${table} WHERE ${key} > ${p('lo')} ORDER BY ${key} LIMIT ${p('limit')}) AS page`,
  )
  make(c, 'total', () => `SELECT count(*) AS n FROM ${table}`)
  make(c, 'remaining', p => `SELECT count(*) AS n FROM ${table} WHERE ${key} > ${p('lo')}`)
  for (const first of [true, false]) {
    const suffix = first ? 'First' : ''
    make(
      c,
      `selectRange${suffix}`,
      p => `SELECT ${all} FROM ${table} WHERE ${range(c, p, first)} ORDER BY ${key}`,
    )
    make(
      c,
      `lockRange${suffix}`,
      p =>
        `SELECT ${all} FROM ${table} WHERE ${range(c, p, first)} ORDER BY ${key}${lockSuffix(c)}`,
    )
  }
}

/** The statements that read and write one row. */
function writeStatements(c: Same, sources: readonly string[], targets: readonly string[]): void {
  const { table, key, all, q } = c
  const write =
    (columns: readonly string[]): Build =>
    p =>
      `UPDATE ${table} SET ${columns.map(name => `${q(name)} = ${p(name)}`).join(', ')} WHERE ${key} = ${p('key')}`
  make(c, 'selectKey', p => `SELECT ${all} FROM ${table} WHERE ${key} = ${p('key')}`)
  make(c, 'lockKey', p => `SELECT ${all} FROM ${table} WHERE ${key} = ${p('key')}${lockSuffix(c)}`)
  make(c, 'writeTarget', write(targets))
  make(c, 'writeSource', write(sources))
}

/** The expressions of one direction and the columns that they read and write. */
interface DirectionSpec {
  exprs: Record<string, Expr> | null
  reads: readonly string[]
  writes: readonly string[]
}

function directionStatements(c: Same, name: 'Forward' | 'Reverse', spec: DirectionSpec): void {
  const { exprs, reads, writes } = spec
  if (!exprs) return
  const { table, key, all } = c
  const rendered = writes.map(column => {
    const e = exprs[column]
    if (!e) throw new ExprError('expr_column', `no expression for "${column}"`)
    return [c.q(column), render(c, e, reads)] as const
  })
  const set = rendered.map(([column, sql]) => `${column} = ${sql}`).join(', ')
  const differs = rendered
    .map(([column, sql]) => distinct(c.options.dialect, column, sql))
    .join(' OR ')
  make(c, `sync${name}`, p => `UPDATE ${table} SET ${set} WHERE ${key} = ${p('key')}`)
  for (const first of [true, false]) {
    const suffix = first ? 'First' : ''
    const where = (p: (name: string) => string): string => `${range(c, p, first)} AND (${differs})`
    make(
      c,
      `backfill${name}${suffix}`,
      p => `UPDATE ${table} SET ${set} WHERE ${range(c, p, first)}`,
    )
    make(c, `diff${name}${suffix}`, p => `SELECT count(*) AS n FROM ${table} WHERE ${where(p)}`)
    // The rows that differ, for a check that also reads the other direction.
    make(
      c,
      `diff${name}Rows${suffix}`,
      p => `SELECT ${all} FROM ${table} WHERE ${where(p)} ORDER BY ${key}`,
    )
    make(
      c,
      `diff${name}Keys${suffix}`,
      p => `SELECT ${key} AS k FROM ${table} WHERE ${where(p)} ORDER BY ${key} LIMIT 20`,
    )
  }
}
