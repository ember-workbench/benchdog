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

/** Adds a parameter to a statement and gives its placeholder. */
export type Param = (name: string) => string

/** The text of each statement of a group, by its name. */
export type Texts = Record<string, (p: Param) => string>

/** Builds one statement. `p(name)` adds a parameter and gives its placeholder. */
export function statement(options: StatementOptions, build: (p: Param) => string): Statement {
  const binds: string[] = []
  const p = (name: string): string => {
    binds.push(name)
    if (options.paramStyle === 'numbered') return `$${binds.length}`
    return options.paramStyle === 'format' ? '%s' : '?'
  }
  return { sql: build(p), binds }
}

/** Builds each statement of a group. */
export const buildAll = (options: StatementOptions, texts: Texts): Record<string, Statement> =>
  Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, statement(options, text)]))

/** True in SQL when two values are not the same. Two NULL values are the same. */
export const distinct = (dialect: Dialect, left: string, right: string): string => {
  if (dialect === 'mysql') return `(NOT (${left} <=> ${right}))`
  if (dialect === 'sqlite') return `(${left} IS NOT ${right})`
  return `(${left} IS DISTINCT FROM ${right})`
}

/** The rows that a statement reads: its columns, its FROM and the key of the source row. */
export interface Rows {
  all: string
  from: string
  key: string
}

type Range = (p: Param, column: string) => string

/**
 * The statements of a range of keys. A statement with `First` in its name starts at the first
 * row. The other one starts after the key `lo`.
 */
const eachRange = (texts: (suffix: 'First' | '', range: Range) => Texts): Texts => ({
  ...texts('First', (p, column) => `${column} <= ${p('hi')}`),
  ...texts('', (p, column) => `${column} > ${p('lo')} AND ${column} <= ${p('hi')}`),
})

/** The end of the next page of keys, and the number of rows. */
export const pageTexts = (table: string, key: string): Texts => ({
  rangeEndFirst: p =>
    `SELECT max(k) AS hi FROM (SELECT ${key} AS k FROM ${table} ORDER BY ${key} LIMIT ${p('limit')}) AS page`,
  rangeEnd: p =>
    `SELECT max(k) AS hi FROM (SELECT ${key} AS k FROM ${table} WHERE ${key} > ${p('lo')} ORDER BY ${key} LIMIT ${p('limit')}) AS page`,
  total: () => `SELECT count(*) AS n FROM ${table}`,
  remaining: p => `SELECT count(*) AS n FROM ${table} WHERE ${key} > ${p('lo')}`,
})

/** The rows with the two sides, and the same rows with the lock `lock`. */
export const rowTexts = ({ all, from, key }: Rows, lock: string): Texts => ({
  ...eachRange((suffix, range) => ({
    [`selectRange${suffix}`]: p =>
      `SELECT ${all} FROM ${from} WHERE ${range(p, key)} ORDER BY ${key}`,
    [`lockRange${suffix}`]: p =>
      `SELECT ${all} FROM ${from} WHERE ${range(p, key)} ORDER BY ${key}${lock}`,
  })),
  selectKey: p => `SELECT ${all} FROM ${from} WHERE ${key} = ${p('key')}`,
  lockKey: p => `SELECT ${all} FROM ${from} WHERE ${key} = ${p('key')}${lock}`,
})

/** An update of the columns of one row from parameters with their names. */
export const updateText =
  (table: string, key: string, columns: readonly string[], dialect: Dialect) =>
  (p: Param): string => {
    const set = columns.map(name => `${quoteName(name, dialect)} = ${p(name)}`).join(', ')
    return `UPDATE ${table} SET ${set} WHERE ${key} = ${p('key')}`
  }

/** A column that a direction writes, in quotes, and the SQL of its value. */
export type Assignment = readonly [column: string, sql: string]

/** The SQL of each column that a direction writes. */
export const assignments = (
  exprs: Record<string, Expr>,
  writes: readonly string[],
  dialect: Dialect,
  render: (e: Expr) => string,
): Assignment[] =>
  writes.map(column => {
    const e = exprs[column]
    if (!e) throw new ExprError('expr_column', `no expression for "${column}"`)
    return [quoteName(column, dialect), render(e)]
  })

/** One direction of the sync: forward sets the new side, and reverse sets the old side. */
export interface Direction {
  name: 'Forward' | 'Reverse'
  rows: Rows
  /** True in SQL for a row whose written side is not the transform of the other side. */
  differs: string
  /** The statement that writes the rows of a condition on the key `writeKey`. */
  write: (where: string) => string
  writeKey: string
}

/** The sync of one row, the backfill, and the rows that differ. */
export const directionTexts = ({ name, rows, differs, write, writeKey }: Direction): Texts => {
  const { all, from, key } = rows
  return {
    [`sync${name}`]: p => write(`${writeKey} = ${p('key')}`),
    ...eachRange((suffix, range) => ({
      [`backfill${name}${suffix}`]: p => write(range(p, writeKey)),
      [`diff${name}${suffix}`]: p =>
        `SELECT count(*) AS n FROM ${from} WHERE ${range(p, key)} AND (${differs})`,
      // The rows that differ, for a check that also reads the other direction.
      [`diff${name}Rows${suffix}`]: p =>
        `SELECT ${all} FROM ${from} WHERE ${range(p, key)} AND (${differs}) ORDER BY ${key}`,
      [`diff${name}Keys${suffix}`]: p =>
        `SELECT ${key} AS k FROM ${from} WHERE ${range(p, key)} AND (${differs}) ORDER BY ${key} LIMIT 20`,
    })),
  }
}

/** The rows that break each invariant. */
export const invariantTexts = (from: string, key: string, invariants: readonly string[]): Texts =>
  Object.fromEntries(
    invariants.flatMap((sql, index) => [
      [`invariant${index + 1}`, () => `SELECT count(*) AS n FROM ${from} WHERE NOT ${sql}`],
      [
        `invariant${index + 1}Keys`,
        () => `SELECT ${key} AS k FROM ${from} WHERE NOT ${sql} ORDER BY ${key} LIMIT 20`,
      ],
    ]),
  )

/**
 * The statements of a same-table plan. The compiler writes them one time, and each runtime
 * runs them with its own driver. A statement with `First` in its name starts at the first row.
 */
export function sameTableStatements(
  plan: Plan,
  expressions: PlanExpressions,
  options: StatementOptions,
): Record<string, Statement> {
  const { dialect } = options
  const q = (name: string): string => quoteName(name, dialect)
  const table = q(plan.source.table)
  // The key is a column that each side can read.
  const keyName = plan.source.key ?? 'id'
  const key = q(keyName)
  const sources = plan.source.columns
  const targets = plan.target.columns.map(column => column.name)
  const rows = { all: [key, ...[...sources, ...targets].map(q)].join(', '), from: table, key }
  const render = (e: Expr, columns: readonly string[]): string =>
    renderExpr(e, {
      dialect,
      columns: [...columns, keyName],
      percentEscape: options.paramStyle === 'format',
    })
  const direction = (
    name: Direction['name'],
    exprs: Record<string, Expr> | null,
    reads: readonly string[],
    writes: readonly string[],
  ): Texts => {
    if (!exprs) return {}
    const values = assignments(exprs, writes, dialect, e => render(e, reads))
    const set = values.map(([column, sql]) => `${column} = ${sql}`).join(', ')
    return directionTexts({
      name,
      rows,
      differs: values.map(([column, sql]) => distinct(dialect, column, sql)).join(' OR '),
      write: where => `UPDATE ${table} SET ${set} WHERE ${where}`,
      writeKey: key,
    })
  }
  return buildAll(options, {
    ...pageTexts(table, key),
    ...rowTexts(rows, dialect === 'sqlite' ? '' : ' FOR UPDATE'),
    writeTarget: updateText(table, key, targets, dialect),
    writeSource: updateText(table, key, sources, dialect),
    ...direction('Forward', expressions.forward, sources, targets),
    ...direction('Reverse', expressions.reverse, targets, sources),
    ...invariantTexts(
      table,
      key,
      expressions.invariants.map(e => render(e, [...sources, ...targets])),
    ),
  })
}
