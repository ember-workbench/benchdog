import { givesRows, singleConnection } from '../executor.js'
import type { Executor, QueryResult, Row } from '../executor.js'

interface SqliteStatementLike {
  all(...params: never[]): unknown[]
  run(...params: never[]): { changes: number | bigint }
  /** better-sqlite3: true when the statement gives rows. */
  reader?: boolean
  /** node:sqlite: the columns of the result. */
  columns?(): unknown[]
}

/** The part of a better-sqlite3 `Database` or a node:sqlite `DatabaseSync` that the adapter uses. */
export interface SqliteLike {
  prepare(sql: string): SqliteStatementLike
}

/** SQLite has no boolean and no date type. A value that it cannot bind becomes one that it can. */
export function sqliteValue(value: unknown): unknown {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  return value
}

function reads(statement: SqliteStatementLike, sql: string): boolean {
  if (typeof statement.reader === 'boolean') return statement.reader
  if (typeof statement.columns === 'function') return statement.columns().length > 0
  return givesRows(sql)
}

/**
 * An executor on better-sqlite3 or on `node:sqlite`. The database has one connection, so the
 * transactions run one at a time.
 */
export function sqliteExecutor(db: SqliteLike): Executor {
  return singleConnection('sqlite', {
    query(sql, params): Promise<QueryResult> {
      try {
        const statement = db.prepare(sql)
        const values = params.map(sqliteValue) as never[]
        if (reads(statement, sql)) {
          return Promise.resolve({ rows: statement.all(...values) as Row[], affected: 0 })
        }
        return Promise.resolve({ rows: [], affected: Number(statement.run(...values).changes) })
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)))
      }
    },
  })
}
