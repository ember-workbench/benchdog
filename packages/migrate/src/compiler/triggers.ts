import { quoteName, renderExpr } from '../expr.js'
import type { Dialect, Expr } from '../expr.js'
import type { Plan } from '../types.js'
import type { PlanExpressions } from './load.js'
import { distinct } from './statements.js'

/** The statements that make and remove the sync triggers of a plan. */
export interface TriggerSql {
  create: string[]
  drop: string[]
}

/** One direction of the sync: the columns that it reads, and an expression for each that it sets. */
interface Flow {
  exprs: Record<string, Expr>
  reads: readonly string[]
  writes: readonly string[]
}

/** A direction with the condition of its insert trigger and the condition of its update trigger. */
interface Rule extends Flow {
  onInsert: string
  onUpdate: string
}

/** The names of a plan, and the SQL of its expressions. */
class Names {
  readonly table: string
  readonly key: string
  /** The first part of the name of each trigger. */
  readonly prefix: string

  constructor(
    plan: Plan,
    readonly dialect: Dialect,
  ) {
    this.table = this.q(plan.source.table)
    this.key = plan.source.key ?? 'id'
    this.prefix = `bdm_${plan.id}`.slice(0, 50)
  }

  q(name: string): string {
    return quoteName(name, this.dialect)
  }

  trigger(suffix: string): string {
    return this.q(`${this.prefix}_${suffix}`)
  }

  row(column: string, which: 'new' | 'old'): string {
    return `${this.q(which)}.${this.q(column)}`
  }

  /** The value of a column that a direction sets, from the new row or from the row in the table. */
  value({ exprs, reads }: Flow, column: string, qualifier?: 'new'): string {
    const columns = [...reads, this.key]
    const { dialect } = this
    return renderExpr(exprs[column]!, { dialect, columns, ...(qualifier ? { qualifier } : {}) })
  }

  /** Each column that a direction sets in the new row, as the store writes an assignment. */
  assign(flow: Flow, form: (column: string, value: string) => string): string {
    return flow.writes
      .map(column => form(this.row(column, 'new'), this.value(flow, column, 'new')))
      .join(' ')
  }
}

/** The conditions of one direction. `back` is the other direction. */
function ruleOf(names: Names, flow: Flow, back: Flow): Rule {
  const any = (columns: readonly string[], test: (column: string) => string): string =>
    `(${columns.map(test).join(' OR ')})`
  const changed = (columns: readonly string[]): string =>
    any(columns, name => distinct(names.dialect, names.row(name, 'new'), names.row(name, 'old')))
  const present = any(flow.reads, name => `${names.row(name, 'new')} IS NOT NULL`)
  const absent = flow.writes.map(name => `${names.row(name, 'new')} IS NULL`).join(' AND ')
  // The columns that this direction reads are not the transform of the columns that it sets.
  const stale = any(back.writes, name =>
    distinct(names.dialect, names.row(name, 'new'), names.value(back, name, 'new')),
  )
  return {
    ...flow,
    onInsert: `${present} AND (${absent})`,
    onUpdate: `${changed(flow.reads)} AND (NOT ${changed(flow.writes)}) AND ${stale}`,
  }
}

type WriteTriggers = (names: Names, forward: Rule, reverse: Rule) => TriggerSql

/** SQLite cannot change the new row in a trigger. An UPDATE after the write does the sync. */
const sqliteTriggers: WriteTriggers = (names, forward, reverse) => {
  const { table, key } = names
  const update = (rule: Rule): string => {
    const set = rule.writes.map(column => `${names.q(column)} = ${names.value(rule, column)}`)
    return `UPDATE ${table} SET ${set.join(', ')} WHERE ${names.q(key)} = ${names.row(key, 'new')};`
  }
  const create = (suffix: string, event: string, when: string, rule: Rule): string =>
    `CREATE TRIGGER ${names.trigger(suffix)} AFTER ${event} ON ${table} FOR EACH ROW WHEN ${when} BEGIN ${update(rule)} END`
  return {
    create: [
      create('ins_fwd', 'INSERT', forward.onInsert, forward),
      create('ins_rev', 'INSERT', reverse.onInsert, reverse),
      create('upd_fwd', 'UPDATE', forward.onUpdate, forward),
      create('upd_rev', 'UPDATE', reverse.onUpdate, reverse),
    ],
    drop: ['ins_fwd', 'ins_rev', 'upd_fwd', 'upd_rev'].map(
      suffix => `DROP TRIGGER IF EXISTS ${names.trigger(suffix)}`,
    ),
  }
}

const mysqlTriggers: WriteTriggers = (names, forward, reverse) => {
  const assign = (rule: Rule): string =>
    names.assign(rule, (column, value) => `SET ${column} = ${value};`)
  const create = (suffix: string, event: string, first: string, second: string): string =>
    `CREATE TRIGGER ${names.trigger(suffix)} BEFORE ${event} ON ${names.table} FOR EACH ROW ` +
    `BEGIN IF ${first} THEN ${assign(forward)} ELSEIF ${second} THEN ${assign(reverse)} END IF; END`
  return {
    create: [
      create('ins', 'INSERT', forward.onInsert, reverse.onInsert),
      create('upd', 'UPDATE', forward.onUpdate, reverse.onUpdate),
    ],
    drop: ['ins', 'upd'].map(suffix => `DROP TRIGGER IF EXISTS ${names.trigger(suffix)}`),
  }
}

/** PostgreSQL: one function for the two events, and one trigger that runs it. */
const postgresTriggers: WriteTriggers = (names, forward, reverse) => {
  const { table } = names
  const assign = (rule: Rule): string =>
    names.assign(rule, (column, value) => `${column} := ${value};`)
  const sync = names.trigger('sync')
  return {
    create: [
      `CREATE OR REPLACE FUNCTION ${sync}() RETURNS trigger AS $bdm$ BEGIN ` +
        `IF TG_OP = 'INSERT' THEN ` +
        `IF ${forward.onInsert} THEN ${assign(forward)} ` +
        `ELSIF ${reverse.onInsert} THEN ${assign(reverse)} END IF; ` +
        `ELSIF ${forward.onUpdate} THEN ${assign(forward)} ` +
        `ELSIF ${reverse.onUpdate} THEN ${assign(reverse)} END IF; ` +
        `RETURN NEW; END $bdm$ LANGUAGE plpgsql`,
      `CREATE TRIGGER ${sync} BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${sync}()`,
    ],
    drop: [`DROP TRIGGER IF EXISTS ${sync} ON ${table}`, `DROP FUNCTION IF EXISTS ${sync}()`],
  }
}

const WRITERS: Record<Dialect, WriteTriggers> = {
  postgres: postgresTriggers,
  mysql: mysqlTriggers,
  sqlite: sqliteTriggers,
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
  // The plan rules refuse a hook with a trigger (hook_trigger).
  if (!expressions.forward || !expressions.reverse) return null
  const sources = plan.source.columns
  const targets = plan.target.columns.map(column => column.name)
  const forward: Flow = { exprs: expressions.forward, reads: sources, writes: targets }
  const reverse: Flow = { exprs: expressions.reverse, reads: targets, writes: sources }
  const names = new Names(plan, dialect)
  return WRITERS[dialect](names, ruleOf(names, forward, reverse), ruleOf(names, reverse, forward))
}
