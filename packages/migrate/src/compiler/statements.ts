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
  const { dialect } = options
  const q = (name: string): string => quoteName(name, dialect)
  const table = q(plan.source.table)
  const key = q(plan.source.key ?? 'id')
  const sources = plan.source.columns
  const targets = plan.target.columns.map(column => column.name)
  const percentEscape = options.paramStyle === 'format'
  const render = (e: Expr, columns: readonly string[]): string =>
    renderExpr(e, { dialect, columns, percentEscape })
  const out: Record<string, Statement> = {}
  const make = (name: string, build: (p: (name: string) => string) => string): void => {
    out[name] = statement(options, build)
  }
  const range = (p: (name: string) => string, first: boolean): string =>
    first ? `${key} <= ${p('hi')}` : `${key} > ${p('lo')} AND ${key} <= ${p('hi')}`

  make(
    'rangeEndFirst',
    p =>
      `SELECT max(k) AS hi FROM (SELECT ${key} AS k FROM ${table} ORDER BY ${key} LIMIT ${p('limit')}) AS page`,
  )
  make(
    'rangeEnd',
    p =>
      `SELECT max(k) AS hi FROM (SELECT ${key} AS k FROM ${table} WHERE ${key} > ${p('lo')} ORDER BY ${key} LIMIT ${p('limit')}) AS page`,
  )
  make('total', () => `SELECT count(*) AS n FROM ${table}`)
  make('remaining', p => `SELECT count(*) AS n FROM ${table} WHERE ${key} > ${p('lo')}`)

  const all = [key, ...sources.map(q), ...targets.map(q)].join(', ')
  for (const first of [true, false]) {
    const suffix = first ? 'First' : ''
    make(
      `selectRange${suffix}`,
      p => `SELECT ${all} FROM ${table} WHERE ${range(p, first)} ORDER BY ${key}`,
    )
    make(
      `lockRange${suffix}`,
      p =>
        `SELECT ${all} FROM ${table} WHERE ${range(p, first)} ORDER BY ${key}${dialect === 'sqlite' ? '' : ' FOR UPDATE'}`,
    )
  }
  make('selectKey', p => `SELECT ${all} FROM ${table} WHERE ${key} = ${p('key')}`)
  make(
    'lockKey',
    p =>
      `SELECT ${all} FROM ${table} WHERE ${key} = ${p('key')}${dialect === 'sqlite' ? '' : ' FOR UPDATE'}`,
  )
  make(
    'writeTarget',
    p =>
      `UPDATE ${table} SET ${targets.map(name => `${q(name)} = ${p(name)}`).join(', ')} WHERE ${key} = ${p('key')}`,
  )
  make(
    'writeSource',
    p =>
      `UPDATE ${table} SET ${sources.map(name => `${q(name)} = ${p(name)}`).join(', ')} WHERE ${key} = ${p('key')}`,
  )

  const direction = (
    name: 'Forward' | 'Reverse',
    exprs: Record<string, Expr> | null,
    reads: readonly string[],
    writes: readonly string[],
  ): void => {
    if (!exprs) return
    const rendered = writes.map(column => {
      const e = exprs[column]
      if (!e) throw new ExprError('expr_column', `no expression for "${column}"`)
      return [q(column), render(e, reads)] as const
    })
    const set = rendered.map(([column, sql]) => `${column} = ${sql}`).join(', ')
    const differs = rendered.map(([column, sql]) => distinct(dialect, column, sql)).join(' OR ')
    make(`sync${name}`, p => `UPDATE ${table} SET ${set} WHERE ${key} = ${p('key')}`)
    for (const first of [true, false]) {
      const suffix = first ? 'First' : ''
      make(`backfill${name}${suffix}`, p => `UPDATE ${table} SET ${set} WHERE ${range(p, first)}`)
      make(
        `diff${name}${suffix}`,
        p => `SELECT count(*) AS n FROM ${table} WHERE ${range(p, first)} AND (${differs})`,
      )
      // The rows that differ, for a check that also reads the other direction.
      make(
        `diff${name}Rows${suffix}`,
        p =>
          `SELECT ${all} FROM ${table} WHERE ${range(p, first)} AND (${differs}) ORDER BY ${key}`,
      )
      make(
        `diff${name}Keys${suffix}`,
        p =>
          `SELECT ${key} AS k FROM ${table} WHERE ${range(p, first)} AND (${differs}) ORDER BY ${key} LIMIT 20`,
      )
    }
  }
  // The key is a column that each side can read.
  const keyName = plan.source.key ?? 'id'
  direction('Forward', expressions.forward, [...sources, keyName], targets)
  direction('Reverse', expressions.reverse, [...targets, keyName], sources)

  expressions.invariants.forEach((e, index) => {
    const sql = render(e, [...sources, ...targets, keyName])
    make(`invariant${index + 1}`, () => `SELECT count(*) AS n FROM ${table} WHERE NOT ${sql}`)
    make(
      `invariant${index + 1}Keys`,
      () => `SELECT ${key} AS k FROM ${table} WHERE NOT ${sql} ORDER BY ${key} LIMIT 20`,
    )
  })
  return out
}
