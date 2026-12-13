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
  const percentEscape = options.paramStyle === 'format'
  /** An expression over the rows of `s` (the source) or of `t` (the target, with the key). */
  const render = (e: Expr, columns: readonly string[], side: 's' | 't'): string =>
    renderExpr(e, { dialect, columns: [...columns, keyName], qualifier: side, percentEscape })
  const out: Record<string, Statement> = {}
  const make = (name: string, build: (p: (name: string) => string) => string): void => {
    out[name] = statement(options, build)
  }
  type P = (name: string) => string
  const range = (p: P, first: boolean, column: string): string =>
    first ? `${column} <= ${p('hi')}` : `${column} > ${p('lo')} AND ${column} <= ${p('hi')}`
  const sKey = `${q('s')}.${key}`
  const tKey = `${q('t')}.${key}`

  // The target rows, with the link column under the name of the key.
  const tSide = `(SELECT ${link} AS ${key}, ${targets.map(q).join(', ')} FROM ${T}) AS ${q('t')}`
  const sSide = `${S} AS ${q('s')}`
  const both = (join: 'JOIN' | 'LEFT JOIN'): string =>
    `${sSide} ${join} ${tSide} ON ${tKey} = ${sKey}`
  const all = [
    `${sKey} AS ${key}`,
    ...sources.map(name => `${q('s')}.${q(name)} AS ${q(name)}`),
    ...targets.map(name => `${q('t')}.${q(name)} AS ${q(targetAlias(name))}`),
  ].join(', ')
  // PostgreSQL does not lock the nullable side of an outer join.
  const lock =
    dialect === 'sqlite' ? '' : dialect === 'postgres' ? ` FOR UPDATE OF ${q('s')}` : ' FOR UPDATE'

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
        `SELECT ${all} FROM ${both('LEFT JOIN')} WHERE ${range(p, first, sKey)} ORDER BY ${sKey}`,
    )
    make(
      `lockRange${suffix}`,
      p =>
        `SELECT ${all} FROM ${both('LEFT JOIN')} WHERE ${range(p, first, sKey)} ORDER BY ${sKey}${lock}`,
    )
  }
  make('selectKey', p => `SELECT ${all} FROM ${both('LEFT JOIN')} WHERE ${sKey} = ${p('key')}`)
  make('lockKey', p => `SELECT ${all} FROM ${both('LEFT JOIN')} WHERE ${sKey} = ${p('key')}${lock}`)

  /** The end of an insert that changes the row when the key is there. */
  const upsert = (columns: readonly string[]): string =>
    dialect === 'mysql'
      ? `ON DUPLICATE KEY UPDATE ${columns.map(name => `${q(name)} = VALUES(${q(name)})`).join(', ')}`
      : `ON CONFLICT (${link}) DO UPDATE SET ${columns.map(name => `${q(name)} = excluded.${q(name)}`).join(', ')}`

  // The write of the values of a hook. A source row that is not there gets no target row:
  // a deleted row does not come back.
  make('writeTarget', p =>
    rewrite
      ? `INSERT INTO ${T} (${link}, ${targets.map(q).join(', ')}) ` +
        `SELECT ${sKey}, ${targets.map(name => p(name)).join(', ')} FROM ${sSide} WHERE ${sKey} = ${p('key')} ` +
        upsert(targets)
      : `UPDATE ${T} SET ${targets.map(name => `${q(name)} = ${p(name)}`).join(', ')} WHERE ${link} = ${p('key')}`,
  )
  make(
    'writeSource',
    p =>
      `UPDATE ${S} SET ${sources.map(name => `${q(name)} = ${p(name)}`).join(', ')} WHERE ${key} = ${p('key')}`,
  )

  /** An update of one table from the rows of the other table, with the alias `s` or `t`. */
  const updateFrom = (
    table: string,
    tableKey: string,
    from: string,
    side: 's' | 't',
    set: readonly (readonly [string, string])[],
    where: string,
  ): string => {
    const other = `${q(side)}.${key}`
    if (dialect === 'mysql') {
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

  const rendered = (
    exprs: Record<string, Expr>,
    reads: readonly string[],
    writes: readonly string[],
    side: 's' | 't',
  ): (readonly [string, string])[] =>
    writes.map(column => {
      const e = exprs[column]
      if (!e) throw new ExprError('expr_column', `no expression for "${column}"`)
      return [q(column), render(e, reads, side)] as const
    })

  const { forward, reverse } = expressions
  if (forward) {
    const set = rendered(forward, sources, targets, 's')
    const write = (where: string): string =>
      rewrite
        ? `INSERT INTO ${T} (${link}, ${targets.map(q).join(', ')}) ` +
          `SELECT ${sKey}, ${set.map(([, sql]) => sql).join(', ')} FROM ${sSide} WHERE ${where} ` +
          upsert(targets)
        : updateFrom(T, link, sSide, 's', set, where)
    // The target row is absent, or it is not the transform of the source row.
    const differs = [
      ...(rewrite ? [`${tKey} IS NULL`] : []),
      ...set.map(([column, sql]) => distinct(dialect, `${q('t')}.${column}`, sql)),
    ].join(' OR ')
    const join = rewrite ? 'LEFT JOIN' : 'JOIN'
    make('syncForward', p => write(`${sKey} = ${p('key')}`))
    for (const first of [true, false]) {
      const suffix = first ? 'First' : ''
      make(`backfillForward${suffix}`, p => write(range(p, first, sKey)))
      make(
        `diffForward${suffix}`,
        p =>
          `SELECT count(*) AS n FROM ${both(join)} WHERE ${range(p, first, sKey)} AND (${differs})`,
      )
      make(
        `diffForwardRows${suffix}`,
        p =>
          `SELECT ${all} FROM ${both(join)} WHERE ${range(p, first, sKey)} AND (${differs}) ORDER BY ${sKey}`,
      )
      make(
        `diffForwardKeys${suffix}`,
        p =>
          `SELECT ${sKey} AS k FROM ${both(join)} WHERE ${range(p, first, sKey)} AND (${differs}) ORDER BY ${sKey} LIMIT 20`,
      )
    }
  }
  if (reverse) {
    const set = rendered(reverse, targets, sources, 't')
    const differs = set
      .map(([column, sql]) => distinct(dialect, `${q('s')}.${column}`, sql))
      .join(' OR ')
    make('syncReverse', p => updateFrom(S, key, tSide, 't', set, `${tKey} = ${p('key')}`))
    for (const first of [true, false]) {
      const suffix = first ? 'First' : ''
      make(`backfillReverse${suffix}`, p =>
        updateFrom(S, key, tSide, 't', set, range(p, first, tKey)),
      )
      make(
        `diffReverse${suffix}`,
        p =>
          `SELECT count(*) AS n FROM ${both('JOIN')} WHERE ${range(p, first, sKey)} AND (${differs})`,
      )
      make(
        `diffReverseRows${suffix}`,
        p =>
          `SELECT ${all} FROM ${both('JOIN')} WHERE ${range(p, first, sKey)} AND (${differs}) ORDER BY ${sKey}`,
      )
      make(
        `diffReverseKeys${suffix}`,
        p =>
          `SELECT ${sKey} AS k FROM ${both('JOIN')} WHERE ${range(p, first, sKey)} AND (${differs}) ORDER BY ${sKey} LIMIT 20`,
      )
    }
  }

  if (rewrite) {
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

  // An invariant of a plan with two tables reads the new side: the target columns and the key.
  expressions.invariants.forEach((e, index) => {
    const sql = render(e, targets, 't')
    make(`invariant${index + 1}`, () => `SELECT count(*) AS n FROM ${tSide} WHERE NOT ${sql}`)
    make(
      `invariant${index + 1}Keys`,
      () => `SELECT ${tKey} AS k FROM ${tSide} WHERE NOT ${sql} ORDER BY ${tKey} LIMIT 20`,
    )
  })
  return out
}
