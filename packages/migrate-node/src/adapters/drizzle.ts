import { givesRows, singleConnection } from '../executor.js'
import type { Dialect, Executor, QueryResult, Row, Session } from '../executor.js'

/** The part of a Drizzle database or transaction that the adapter uses. */
export interface DrizzleLike {
  /** PostgreSQL and MySQL. */
  execute?(query: never): unknown
  /** SQLite. */
  all?(query: never): unknown
  run?(query: never): unknown
  transaction?(fn: (tx: unknown) => Promise<unknown>): unknown
}

export interface DrizzleOptions {
  /** The `sql` export of the `drizzle-orm` package of the app. */
  sql: (strings: TemplateStringsArray, ...values: never[]) => unknown
  dialect: Dialect
}

/**
 * The text between the placeholders of a statement, and the values in the order of the
 * placeholders. A placeholder in a quoted string or name stays as text.
 */
export function splitPlaceholders(
  text: string,
  params: readonly unknown[],
  dialect: Dialect,
): { parts: string[]; values: unknown[] } {
  const parts: string[] = []
  const values: unknown[] = []
  let part = ''
  let quote: string | null = null
  for (let at = 0; at < text.length; at++) {
    const char = text.charAt(at)
    if (quote !== null) {
      if (char === quote) quote = null
    } else if (char === "'" || char === '"' || char === '`') {
      quote = char
    } else if (dialect === 'postgres' && char === '$') {
      const digits = /^\d+/.exec(text.slice(at + 1))?.[0]
      if (digits !== undefined) {
        parts.push(part)
        part = ''
        values.push(params[Number(digits) - 1])
        at += digits.length
        continue
      }
    } else if (dialect !== 'postgres' && char === '?') {
      parts.push(part)
      part = ''
      values.push(params[values.length])
      continue
    }
    part += char
  }
  parts.push(part)
  return { parts, values }
}

/**
 * An executor on a Drizzle database (node-postgres, postgres.js, mysql2, better-sqlite3 or
 * libSQL). It builds each statement with the `sql` tag of Drizzle, so that it runs on the
 * connection of the database or of the transaction that you give.
 *
 *   drizzleExecutor(db, { sql, dialect: 'postgres' })
 *
 * On SQLite, Drizzle has no async transaction for a sync driver. The adapter sends BEGIN and
 * COMMIT itself.
 */
export function drizzleExecutor(db: DrizzleLike, options: DrizzleOptions): Executor {
  const { dialect } = options
  const build = (text: string, params: readonly unknown[]): never => {
    const { parts, values } = splitPlaceholders(text, params, dialect)
    const strings = Object.assign(parts, { raw: parts }) as unknown as TemplateStringsArray
    return options.sql(strings, ...(values as never[])) as never
  }
  const session = (target: DrizzleLike): Session => ({
    async query(text, params): Promise<QueryResult> {
      const query = build(text, params)
      if (dialect === 'sqlite') {
        if (givesRows(text)) return { rows: (await target.all!(query)) as Row[], affected: 0 }
        const done = ((await target.run!(query)) ?? {}) as {
          changes?: number
          rowsAffected?: number
        }
        return { rows: [], affected: Number(done.changes ?? done.rowsAffected ?? 0) }
      }
      let result: unknown = await target.execute!(query)
      // mysql2 gives [rows or header, fields].
      if (dialect === 'mysql' && Array.isArray(result)) result = result[0]
      if (Array.isArray(result)) {
        const count = (result as { count?: number }).count
        return { rows: [...result] as Row[], affected: givesRows(text) ? 0 : (count ?? 0) }
      }
      const answer = (result ?? {}) as {
        rows?: Row[]
        rowCount?: number | null
        affectedRows?: number
      }
      return {
        rows: givesRows(text) ? (answer.rows ?? []) : [],
        affected: givesRows(text) ? 0 : (answer.rowCount ?? answer.affectedRows ?? 0),
      }
    },
  })
  if (dialect === 'sqlite') return singleConnection(dialect, session(db))
  const make = (target: DrizzleLike): Executor => ({
    dialect,
    query: (text, params = []) => session(target).query(text, params),
    // Drizzle makes a savepoint for a transaction in a transaction.
    transaction: fn =>
      target.transaction!(tx => fn(make(tx as DrizzleLike))) as ReturnType<typeof fn>,
  })
  return make(db)
}
