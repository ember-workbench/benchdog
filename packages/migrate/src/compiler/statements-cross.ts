import { ExprError, quoteName } from '../expr.js'
import type { Dialect, Expr } from '../expr.js'
import { sourceStore, targetStore } from '../plan.js'
import type { Plan } from '../types.js'
import type { PlanExpressions } from './load.js'
import { UnsupportedError } from './unsupported.js'
import { statement } from './statements.js'
import type { Statement, StatementOptions } from './statements.js'

/** The outbox table of a cross-store plan. The expand migration makes it. */
export const outboxTable = (id: string): string => `bdm_outbox_${id}`.slice(0, 63)

/**
 * The column of the other side that each column comes from, when the transform of a direction
 * is one plain column for each column. A cross-store transform has no SQL: the two sides are
 * not in one database. So a transform is a hook, or it is this mapping.
 */
export function plainMapping(
  exprs: Record<string, Expr> | null,
  where: string,
): Record<string, string> | null {
  if (!exprs) return null
  return Object.fromEntries(
    Object.entries(exprs).map(([column, e]) => {
      if (e.t !== 'col') {
        throw new ExprError(
          'expr_unsupported',
          `${where}.${column}: a cross-store transform is a hook or the name of one column`,
        )
      }
      return [column, e.name]
    }),
  )
}

/** A cross-store plan that this compiler writes: from Redis to a SQL database. */
export function checkCrossStore(plan: Plan): void {
  const from = sourceStore(plan)
  const to = targetStore(plan)
  if (from !== 'redis' || to === 'redis' || to === 'salesforce') {
    throw new UnsupportedError(
      `The compiler does not write a cross-store plan from ${from} to ${to} yet.`,
    )
  }
  if ((plan.verify?.invariants ?? []).length > 0) {
    throw new UnsupportedError('A cross-store plan has no SQL invariants yet.')
  }
}

/**
 * The statements of a cross-store plan, for the SQL side: the target table and the outbox.
 * The source side is Redis: one hash for each row, with the key `<source.table>:<key>`.
 *
 * - Before the cut over, Redis has the authority. The runtime writes the target row after
 *   each write to Redis, and the backfill and the diff find a write that did not get there.
 * - After the cut over, the database has the authority. The app adds an outbox row in the
 *   transaction of each write. A relay sends the row of that key to Redis, in order.
 */
export function crossStoreStatements(
  plan: Plan,
  _expressions: PlanExpressions,
  options: StatementOptions,
): Record<string, Statement> {
  const { dialect } = options
  const q = (name: string): string => quoteName(name, dialect)
  const T = q(plan.target.table)
  const link = q(plan.target.key ?? plan.source.key ?? 'id')
  const targets = plan.target.columns.map(column => column.name)
  const outbox = q(outboxTable(plan.id))
  const columns = [link, ...targets.map(q)].join(', ')
  const side: Side = { q, T, link, targets, columns, outbox }
  const upsert = upsertClause(side, dialect)
  const out: Record<string, Statement> = {}
  const made = [...targetBuilds(side, upsert), ...outboxBuilds(side)]
  for (const [name, build] of made) out[name] = statement(options, build)
  return out
}

type Build = (p: (name: string) => string) => string

/** The quoted names that the statements of a cross-store plan share. */
interface Side {
  q: (name: string) => string
  T: string
  link: string
  targets: readonly string[]
  columns: string
  outbox: string
}

function upsertClause(side: Side, dialect: Dialect): string {
  const { q, link, targets } = side
  if (dialect === 'mysql') {
    return `ON DUPLICATE KEY UPDATE ${targets.map(name => `${q(name)} = VALUES(${q(name)})`).join(', ')}`
  }
  return `ON CONFLICT (${link}) DO UPDATE SET ${targets.map(name => `${q(name)} = excluded.${q(name)}`).join(', ')}`
}

/** The statements of the target table, in the order of their keys. */
function targetBuilds(side: Side, upsert: string): [string, Build][] {
  const { T, link, targets, columns } = side
  return [
    [
      'writeTarget',
      p =>
        `INSERT INTO ${T} (${columns}) VALUES (${[p('key'), ...targets.map(name => p(name))].join(', ')}) ${upsert}`,
    ],
    ['deleteTarget', p => `DELETE FROM ${T} WHERE ${link} = ${p('key')}`],
    ['selectTarget', p => `SELECT ${columns} FROM ${T} WHERE ${link} = ${p('key')}`],
    ['targetTotal', () => `SELECT count(*) AS n FROM ${T}`],
    ['targetRangeFirst', p => `SELECT ${columns} FROM ${T} ORDER BY ${link} LIMIT ${p('limit')}`],
    [
      'targetRange',
      p =>
        `SELECT ${columns} FROM ${T} WHERE ${link} > ${p('lo')} ORDER BY ${link} LIMIT ${p('limit')}`,
    ],
  ]
}

/** The outbox: one row for each write to the target table after the cut over. */
function outboxBuilds(side: Side): [string, Build][] {
  const { q, outbox } = side
  return [
    [
      'outboxAdd',
      p =>
        `INSERT INTO ${outbox} (${q('key')}, ${q('op')}, ${q('created_at')}) VALUES (${p('key')}, ${p('op')}, ${p('at')})`,
    ],
    [
      'outboxPending',
      p =>
        `SELECT ${q('id')}, ${q('key')}, ${q('op')} FROM ${outbox} WHERE ${q('done_at')} IS NULL ORDER BY ${q('id')} LIMIT ${p('limit')}`,
    ],
    [
      'outboxDone',
      p => `UPDATE ${outbox} SET ${q('done_at')} = ${p('at')} WHERE ${q('id')} = ${p('id')}`,
    ],
    ['outboxCount', () => `SELECT count(*) AS n FROM ${outbox} WHERE ${q('done_at')} IS NULL`],
  ]
}

const TIMESTAMP: Record<Dialect, string> = {
  postgres: 'timestamp(6)',
  mysql: 'datetime(6)',
  sqlite: 'datetime(6)',
}

const SERIAL: Record<Dialect, string> = {
  postgres: 'bigserial PRIMARY KEY',
  mysql: 'bigint NOT NULL AUTO_INCREMENT PRIMARY KEY',
  sqlite: 'integer PRIMARY KEY AUTOINCREMENT',
}

/** The statements that make and remove the outbox table of a cross-store plan. */
export function outboxSql(id: string, dialect: Dialect): { create: string[]; drop: string[] } {
  const q = (name: string): string => quoteName(name, dialect)
  const table = q(outboxTable(id))
  const columns = [
    `${q('id')} ${SERIAL[dialect]}`,
    `${q('key')} varchar(255) NOT NULL`,
    `${q('op')} varchar(16) NOT NULL`,
    `${q('created_at')} ${TIMESTAMP[dialect]} NOT NULL`,
    `${q('done_at')} ${TIMESTAMP[dialect]} NULL`,
  ]
  return {
    create: [`CREATE TABLE ${table} (\n  ${columns.join(',\n  ')}\n)`],
    drop: [`DROP TABLE ${table}`],
  }
}
