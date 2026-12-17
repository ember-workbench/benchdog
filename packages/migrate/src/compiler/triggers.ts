import { quoteName, renderExpr } from '../expr.js'
import type { Dialect, Expr } from '../expr.js'
import type { Plan } from '../types.js'
import type { PlanExpressions } from './load.js'

/** The statements that make and remove the sync triggers of a plan. */
export interface TriggerSql {
  create: string[]
  drop: string[]
}

const distinct = (dialect: Dialect, left: string, right: string): string => {
  if (dialect === 'mysql') return `(NOT (${left} <=> ${right}))`
  if (dialect === 'sqlite') return `(${left} IS NOT ${right})`
  return `(${left} IS DISTINCT FROM ${right})`
}

/**
 * The sync triggers of a same-table plan. They keep the two sides equal for each write, also
 * a write that does not go through the app. They do not read the phase:
 *
 * - A write that changes only the old side sets the new side (forward).
 * - A write that changes only the new side sets the old side (reverse).
 * - A write that changes both sides stays as it is: the writer did the dual write.
 * - A write that leaves the other side equal to its transform stays as it is. This rule stops
 *   a loop, and it keeps the old side as it is when the backfill sets the new side.
 */
export function syncTriggers(
  plan: Plan,
  expressions: PlanExpressions,
  dialect: Dialect,
): TriggerSql | null {
  if (plan.sync?.mode !== 'trigger' && plan.sync?.triggerNet !== true) return null
  const { forward, reverse } = expressions
  // The plan rules refuse a hook with a trigger (hook_trigger).
  if (!forward || !reverse) return null
  const c = syncContext(plan, dialect, forward, reverse)
  if (dialect === 'sqlite') return sqliteTriggers(c)
  if (dialect === 'mysql') return mysqlTriggers(c)
  return postgresTriggers(c)
}

type Exprs = Record<string, Expr>

/** The names, the columns and the conditions that the triggers of each dialect share. */
interface Sync {
  dialect: Dialect
  table: string
  key: string
  sources: readonly string[]
  targets: readonly string[]
  name: string
  forward: Exprs
  reverse: Exprs
  forwardWhen: string
  reverseWhen: string
  forwardInsert: string
  reverseInsert: string
}

const q = (c: Pick<Sync, 'dialect'>, name: string): string => quoteName(name, c.dialect)

/** An expression over the columns of the new row, or of the row in the table. */
const render = (c: Sync, e: Expr, reads: readonly string[], qualifier?: string): string =>
  renderExpr(e, {
    dialect: c.dialect,
    columns: [...reads, c.key],
    ...(qualifier ? { qualifier } : {}),
  })

const row = (c: Pick<Sync, 'dialect'>, column: string, which: 'new' | 'old'): string =>
  `${q(c, which)}.${q(c, column)}`

const changed = (c: Pick<Sync, 'dialect'>, columns: readonly string[]): string =>
  `(${columns.map(column => distinct(c.dialect, row(c, column, 'new'), row(c, column, 'old'))).join(' OR ')})`

const same = (c: Pick<Sync, 'dialect'>, columns: readonly string[]): string =>
  `(NOT ${changed(c, columns)})`

const present = (c: Pick<Sync, 'dialect'>, columns: readonly string[]): string =>
  `(${columns.map(column => `${row(c, column, 'new')} IS NOT NULL`).join(' OR ')})`

const absent = (c: Pick<Sync, 'dialect'>, columns: readonly string[]): string =>
  `(${columns.map(column => `${row(c, column, 'new')} IS NULL`).join(' AND ')})`

/** The expressions of one direction and the columns that they read and write. */
interface Direction {
  exprs: Exprs
  reads: readonly string[]
  writes: readonly string[]
}

/** True when the written columns of the new row are not the transform of the read columns. */
const stale = (c: Sync, { exprs, reads, writes }: Direction): string =>
  `(${writes.map(column => distinct(c.dialect, row(c, column, 'new'), render(c, exprs[column]!, reads, 'new'))).join(' OR ')})`

const forwardOf = (c: Sync): Direction => ({
  exprs: c.forward,
  reads: c.sources,
  writes: c.targets,
})

const reverseOf = (c: Sync): Direction => ({
  exprs: c.reverse,
  reads: c.targets,
  writes: c.sources,
})

function syncContext(plan: Plan, dialect: Dialect, forward: Exprs, reverse: Exprs): Sync {
  const table = quoteName(plan.source.table, dialect)
  const key = plan.source.key ?? 'id'
  const sources = plan.source.columns
  const targets = plan.target.columns.map(column => column.name)
  const c: Sync = {
    dialect,
    table,
    key,
    sources,
    targets,
    name: `bdm_${plan.id}`.slice(0, 50),
    forward,
    reverse,
    forwardWhen: '',
    reverseWhen: '',
    forwardInsert: '',
    reverseInsert: '',
  }
  c.forwardWhen = `${changed(c, sources)} AND ${same(c, targets)} AND ${stale(c, reverseOf(c))}`
  c.reverseWhen = `${changed(c, targets)} AND ${same(c, sources)} AND ${stale(c, forwardOf(c))}`
  c.forwardInsert = `${present(c, sources)} AND ${absent(c, targets)}`
  c.reverseInsert = `${present(c, targets)} AND ${absent(c, sources)}`
  return c
}

/** SQLite cannot change the new row in a trigger. An UPDATE after the write does the sync. */
function sqliteUpdate(c: Sync, { exprs, reads, writes }: Direction): string {
  const sets = writes.map(column => `${q(c, column)} = ${render(c, exprs[column]!, reads)}`)
  return `UPDATE ${c.table} SET ${sets.join(', ')} WHERE ${q(c, c.key)} = ${row(c, c.key, 'new')};`
}

function sqliteTriggers(c: Sync): TriggerSql {
  const trigger = (suffix: string, event: string, when: string, body: string): string =>
    `CREATE TRIGGER ${q(c, `${c.name}_${suffix}`)} AFTER ${event} ON ${c.table} FOR EACH ROW WHEN ${when} BEGIN ${body} END`
  const names = ['ins_fwd', 'ins_rev', 'upd_fwd', 'upd_rev']
  return {
    create: [
      trigger('ins_fwd', 'INSERT', c.forwardInsert, sqliteUpdate(c, forwardOf(c))),
      trigger('ins_rev', 'INSERT', c.reverseInsert, sqliteUpdate(c, reverseOf(c))),
      trigger('upd_fwd', 'UPDATE', c.forwardWhen, sqliteUpdate(c, forwardOf(c))),
      trigger('upd_rev', 'UPDATE', c.reverseWhen, sqliteUpdate(c, reverseOf(c))),
    ],
    drop: names.map(suffix => `DROP TRIGGER IF EXISTS ${q(c, `${c.name}_${suffix}`)}`),
  }
}

type Form = (column: string, value: string) => string

const assign = (c: Sync, direction: Direction, form: Form): string =>
  direction.writes
    .map(column =>
      form(row(c, column, 'new'), render(c, direction.exprs[column]!, direction.reads, 'new')),
    )
    .join(' ')

function mysqlTriggers(c: Sync): TriggerSql {
  const set: Form = (column, value) => `SET ${column} = ${value};`
  const body = (first: string, second: string): string =>
    `BEGIN IF ${first} THEN ${assign(c, forwardOf(c), set)} ELSEIF ${second} THEN ${assign(c, reverseOf(c), set)} END IF; END`
  return {
    create: [
      `CREATE TRIGGER ${q(c, `${c.name}_ins`)} BEFORE INSERT ON ${c.table} FOR EACH ROW ${body(c.forwardInsert, c.reverseInsert)}`,
      `CREATE TRIGGER ${q(c, `${c.name}_upd`)} BEFORE UPDATE ON ${c.table} FOR EACH ROW ${body(c.forwardWhen, c.reverseWhen)}`,
    ],
    drop: [
      `DROP TRIGGER IF EXISTS ${q(c, `${c.name}_ins`)}`,
      `DROP TRIGGER IF EXISTS ${q(c, `${c.name}_upd`)}`,
    ],
  }
}

function postgresTriggers(c: Sync): TriggerSql {
  const set: Form = (column, value) => `${column} := ${value};`
  const fn = q(c, `${c.name}_sync`)
  const forwardSet = assign(c, forwardOf(c), set)
  const reverseSet = assign(c, reverseOf(c), set)
  return {
    create: [
      `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $bdm$ BEGIN ` +
        `IF TG_OP = 'INSERT' THEN ` +
        `IF ${c.forwardInsert} THEN ${forwardSet} ` +
        `ELSIF ${c.reverseInsert} THEN ${reverseSet} END IF; ` +
        `ELSIF ${c.forwardWhen} THEN ${forwardSet} ` +
        `ELSIF ${c.reverseWhen} THEN ${reverseSet} END IF; ` +
        `RETURN NEW; END $bdm$ LANGUAGE plpgsql`,
      `CREATE TRIGGER ${q(c, `${c.name}_sync`)} BEFORE INSERT OR UPDATE ON ${c.table} FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
    ],
    drop: [
      `DROP TRIGGER IF EXISTS ${q(c, `${c.name}_sync`)} ON ${c.table}`,
      `DROP FUNCTION IF EXISTS ${fn}()`,
    ],
  }
}
