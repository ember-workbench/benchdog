import { ExprError, quoteName, renderExpr } from '../expr.js'
import type { Dialect, Expr } from '../expr.js'
import type { Plan } from '../types.js'
import type { PlanExpressions } from './load.js'
import {
  assignments,
  buildAll,
  directionTexts,
  distinct,
  invariantTexts,
  pageTexts,
  rowTexts,
  updateText,
} from './statements.js'
import type { Assignment, Rows, Statement, StatementOptions, Texts } from './statements.js'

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

/** A table of the plan: its name, the column with the key of the source row, and its columns. */
interface Table {
  name: string
  key: string
  columns: readonly string[]
}

/** One side of a join: a FROM with the alias `s` or `t`, and the key of the source row in it. */
interface Side {
  alias: 's' | 't'
  from: string
  key: string
}

/** The names and the parts of the SQL that the statements of a plan use. */
interface TwoTables {
  dialect: Dialect
  q: (name: string) => string
  /** True for a `table_rewrite`: each source row has one target row. */
  rewrite: boolean
  source: Table
  target: Table
  s: Side
  t: Side
  /** The SQL of an expression over the rows of one side. */
  render: (e: Expr, side: Side, columns: readonly string[]) => string
}

function twoTables(plan: Plan, options: StatementOptions): TwoTables {
  const { dialect } = options
  const q = (name: string): string => quoteName(name, dialect)
  const keyName = plan.source.key ?? 'id'
  const key = q(keyName)
  const source: Table = { name: q(plan.source.table), key, columns: plan.source.columns }
  const target: Table = {
    name: q(plan.target.table),
    key: q(linkOf(plan)),
    columns: plan.target.columns.map(column => column.name),
  }
  if (target.columns.includes(keyName) || source.columns.includes(keyName)) {
    throw new ExprError('expr_column', `"${keyName}" is the key. It cannot be a column of a side.`)
  }
  // The target rows, with the link column under the name of the key.
  const rows = `(SELECT ${target.key} AS ${key}, ${target.columns.map(q).join(', ')} FROM ${target.name})`
  const percentEscape = options.paramStyle === 'format'
  return {
    dialect,
    q,
    rewrite: plan.shape === 'table_rewrite',
    source,
    target,
    s: { alias: 's', from: `${source.name} AS ${q('s')}`, key: `${q('s')}.${key}` },
    t: { alias: 't', from: `${rows} AS ${q('t')}`, key: `${q('t')}.${key}` },
    render: (e, { alias }, columns) =>
      renderExpr(e, { dialect, columns: [...columns, keyName], qualifier: alias, percentEscape }),
  }
}

/** The source rows with their target rows. A LEFT JOIN also has a source row with no target row. */
function joinedRows({ q, source, target, s, t }: TwoTables, join: 'JOIN' | 'LEFT JOIN'): Rows {
  const all = [
    `${s.key} AS ${source.key}`,
    ...source.columns.map(name => `${q('s')}.${q(name)} AS ${q(name)}`),
    ...target.columns.map(name => `${q('t')}.${q(name)} AS ${q(targetAlias(name))}`),
  ]
  return {
    all: all.join(', '),
    from: `${s.from} ${join} ${t.from} ON ${t.key} = ${s.key}`,
    key: s.key,
  }
}

function lockOf({ dialect, q }: TwoTables): string {
  if (dialect === 'sqlite') return ''
  // PostgreSQL does not lock the nullable side of an outer join.
  return dialect === 'postgres' ? ` FOR UPDATE OF ${q('s')}` : ' FOR UPDATE'
}

/**
 * An insert of target rows from source rows. It changes the target row when the key is there. A
 * source row that is not there gets no target row: a deleted row does not come back.
 */
function upsertText(
  { dialect, q, target, s }: TwoTables,
  values: readonly string[],
  where: string,
): string {
  const set = (value: (name: string) => string): string =>
    target.columns.map(name => `${q(name)} = ${value(q(name))}`).join(', ')
  const change =
    dialect === 'mysql'
      ? `ON DUPLICATE KEY UPDATE ${set(name => `VALUES(${name})`)}`
      : `ON CONFLICT (${target.key}) DO UPDATE SET ${set(name => `excluded.${name}`)}`
  return (
    `INSERT INTO ${target.name} (${target.key}, ${target.columns.map(q).join(', ')}) ` +
    `SELECT ${s.key}, ${values.join(', ')} FROM ${s.from} WHERE ${where} ${change}`
  )
}

/** An update of one table from the rows of the other side. */
const updateFrom =
  (dialect: Dialect, { name, key }: Table, side: Side, set: readonly Assignment[]) =>
  (where: string): string => {
    const match = `${name}.${key} = ${side.key}`
    if (dialect === 'mysql') {
      const values = set.map(([column, sql]) => `${name}.${column} = ${sql}`).join(', ')
      return `UPDATE ${name} JOIN ${side.from} ON ${match} SET ${values} WHERE ${where}`
    }
    const values = set.map(([column, sql]) => `${column} = ${sql}`).join(', ')
    return `UPDATE ${name} SET ${values} FROM ${side.from} WHERE ${match} AND ${where}`
  }

/** The writes of the values of a hook. */
function hookTexts(two: TwoTables): Texts {
  const { dialect, rewrite, source, target, s } = two
  return {
    writeTarget: rewrite
      ? p => upsertText(two, target.columns.map(p), `${s.key} = ${p('key')}`)
      : updateText(target.name, target.key, target.columns, dialect),
    writeSource: updateText(source.name, source.key, source.columns, dialect),
  }
}

function forwardTexts(two: TwoTables, exprs: Record<string, Expr>): Texts {
  const { dialect, q, rewrite, source, target, s, t } = two
  const set = assignments(exprs, target.columns, dialect, e => two.render(e, s, source.columns))
  const values = set.map(([, sql]) => sql)
  // The target row is absent, or it is not the transform of the source row.
  const differs = [
    ...(rewrite ? [`${t.key} IS NULL`] : []),
    ...set.map(([column, sql]) => distinct(dialect, `${q('t')}.${column}`, sql)),
  ]
  return directionTexts({
    name: 'Forward',
    rows: joinedRows(two, rewrite ? 'LEFT JOIN' : 'JOIN'),
    differs: differs.join(' OR '),
    write: rewrite ? where => upsertText(two, values, where) : updateFrom(dialect, target, s, set),
    writeKey: s.key,
  })
}

function reverseTexts(two: TwoTables, exprs: Record<string, Expr>): Texts {
  const { dialect, q, source, target, t } = two
  const set = assignments(exprs, source.columns, dialect, e => two.render(e, t, target.columns))
  const differs = set.map(([column, sql]) => distinct(dialect, `${q('s')}.${column}`, sql))
  return directionTexts({
    name: 'Reverse',
    rows: joinedRows(two, 'JOIN'),
    differs: differs.join(' OR '),
    write: updateFrom(dialect, source, t, set),
    writeKey: t.key,
  })
}

/** The deletes of a table rewrite, and the target rows with no source row. */
function deleteTexts({ source, target }: TwoTables): Texts {
  const S = source.name
  const T = target.name
  const link = target.key
  const orphan = `NOT EXISTS (SELECT 1 FROM ${S} WHERE ${S}.${source.key} = ${T}.${link})`
  return {
    // A delete goes to the other table in the transaction of the app.
    deleteTarget: p => `DELETE FROM ${T} WHERE ${link} = ${p('key')}`,
    deleteSource: p => `DELETE FROM ${S} WHERE ${source.key} = ${p('key')}`,
    orphans: () => `SELECT count(*) AS n FROM ${T} WHERE ${orphan}`,
    orphanKeys: () => `SELECT ${link} AS k FROM ${T} WHERE ${orphan} ORDER BY ${link} LIMIT 20`,
    deleteOrphans: () => `DELETE FROM ${T} WHERE ${orphan}`,
  }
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
  const two = twoTables(plan, options)
  const { source, target, t, rewrite } = two
  const { forward, reverse } = expressions
  // An invariant of a plan with two tables reads the new side: the target columns and the key.
  const invariants = (): string[] =>
    expressions.invariants.map(e => two.render(e, t, target.columns))
  return buildAll(options, {
    ...pageTexts(source.name, source.key),
    ...rowTexts(joinedRows(two, 'LEFT JOIN'), lockOf(two)),
    ...hookTexts(two),
    ...(forward ? forwardTexts(two, forward) : {}),
    ...(reverse ? reverseTexts(two, reverse) : {}),
    ...(rewrite ? deleteTexts(two) : {}),
    ...invariantTexts(t.from, t.key, invariants()),
  })
}
