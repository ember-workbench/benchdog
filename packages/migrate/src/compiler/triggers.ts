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
  const q = (name: string): string => quoteName(name, dialect)
  const table = q(plan.source.table)
  const key = plan.source.key ?? 'id'
  const sources = plan.source.columns
  const targets = plan.target.columns.map(column => column.name)
  const name = `bdm_${plan.id}`.slice(0, 50)

  /** An expression over the columns of the new row, or of the row in the table. */
  const render = (e: Expr, reads: readonly string[], qualifier?: string): string =>
    renderExpr(e, { dialect, columns: [...reads, key], ...(qualifier ? { qualifier } : {}) })
  const row = (column: string, which: 'new' | 'old'): string => `${q(which)}.${q(column)}`
  const changed = (columns: readonly string[]): string =>
    `(${columns.map(column => distinct(dialect, row(column, 'new'), row(column, 'old'))).join(' OR ')})`
  const same = (columns: readonly string[]): string => `(NOT ${changed(columns)})`
  const present = (columns: readonly string[]): string =>
    `(${columns.map(column => `${row(column, 'new')} IS NOT NULL`).join(' OR ')})`
  const absent = (columns: readonly string[]): string =>
    `(${columns.map(column => `${row(column, 'new')} IS NULL`).join(' AND ')})`
  /** True when the written columns of the new row are not the transform of the read columns. */
  const stale = (
    exprs: Record<string, Expr>,
    reads: readonly string[],
    writes: readonly string[],
  ): string =>
    `(${writes.map(column => distinct(dialect, row(column, 'new'), render(exprs[column]!, reads, 'new'))).join(' OR ')})`

  const forwardWhen = `${changed(sources)} AND ${same(targets)} AND ${stale(reverse, targets, sources)}`
  const reverseWhen = `${changed(targets)} AND ${same(sources)} AND ${stale(forward, sources, targets)}`
  const forwardInsert = `${present(sources)} AND ${absent(targets)}`
  const reverseInsert = `${present(targets)} AND ${absent(sources)}`

  if (dialect === 'sqlite') {
    // SQLite cannot change the new row in a trigger. An UPDATE after the write does the sync.
    const update = (
      exprs: Record<string, Expr>,
      reads: readonly string[],
      writes: readonly string[],
    ): string =>
      `UPDATE ${table} SET ${writes.map(column => `${q(column)} = ${render(exprs[column]!, reads)}`).join(', ')} WHERE ${q(key)} = ${row(key, 'new')};`
    const trigger = (suffix: string, event: string, when: string, body: string): string =>
      `CREATE TRIGGER ${q(`${name}_${suffix}`)} AFTER ${event} ON ${table} FOR EACH ROW WHEN ${when} BEGIN ${body} END`
    const names = ['ins_fwd', 'ins_rev', 'upd_fwd', 'upd_rev']
    return {
      create: [
        trigger('ins_fwd', 'INSERT', forwardInsert, update(forward, sources, targets)),
        trigger('ins_rev', 'INSERT', reverseInsert, update(reverse, targets, sources)),
        trigger('upd_fwd', 'UPDATE', forwardWhen, update(forward, sources, targets)),
        trigger('upd_rev', 'UPDATE', reverseWhen, update(reverse, targets, sources)),
      ],
      drop: names.map(suffix => `DROP TRIGGER IF EXISTS ${q(`${name}_${suffix}`)}`),
    }
  }

  const assign = (
    exprs: Record<string, Expr>,
    reads: readonly string[],
    writes: readonly string[],
    form: (column: string, value: string) => string,
  ): string =>
    writes.map(column => form(row(column, 'new'), render(exprs[column]!, reads, 'new'))).join(' ')

  if (dialect === 'mysql') {
    const set = (column: string, value: string): string => `SET ${column} = ${value};`
    const body = (first: string, second: string): string =>
      `BEGIN IF ${first} THEN ${assign(forward, sources, targets, set)} ELSEIF ${second} THEN ${assign(reverse, targets, sources, set)} END IF; END`
    return {
      create: [
        `CREATE TRIGGER ${q(`${name}_ins`)} BEFORE INSERT ON ${table} FOR EACH ROW ${body(forwardInsert, reverseInsert)}`,
        `CREATE TRIGGER ${q(`${name}_upd`)} BEFORE UPDATE ON ${table} FOR EACH ROW ${body(forwardWhen, reverseWhen)}`,
      ],
      drop: [
        `DROP TRIGGER IF EXISTS ${q(`${name}_ins`)}`,
        `DROP TRIGGER IF EXISTS ${q(`${name}_upd`)}`,
      ],
    }
  }

  const set = (column: string, value: string): string => `${column} := ${value};`
  const fn = q(`${name}_sync`)
  return {
    create: [
      `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $bdm$ BEGIN ` +
        `IF TG_OP = 'INSERT' THEN ` +
        `IF ${forwardInsert} THEN ${assign(forward, sources, targets, set)} ` +
        `ELSIF ${reverseInsert} THEN ${assign(reverse, targets, sources, set)} END IF; ` +
        `ELSIF ${forwardWhen} THEN ${assign(forward, sources, targets, set)} ` +
        `ELSIF ${reverseWhen} THEN ${assign(reverse, targets, sources, set)} END IF; ` +
        `RETURN NEW; END $bdm$ LANGUAGE plpgsql`,
      `CREATE TRIGGER ${q(`${name}_sync`)} BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
    ],
    drop: [
      `DROP TRIGGER IF EXISTS ${q(`${name}_sync`)} ON ${table}`,
      `DROP FUNCTION IF EXISTS ${fn}()`,
    ],
  }
}
