import { inTransaction } from '../executor.js'
import type { Dialect, Executor, QueryResult, Row, Session } from '../executor.js'

/** The part of a Kysely database or transaction that the adapter uses. */
export interface KyselyLike {
  executeQuery(query: never): Promise<{ rows: unknown[]; numAffectedRows?: bigint | number }>
  transaction(): { execute<T>(fn: (trx: unknown) => Promise<T>): Promise<T> }
  readonly isTransaction?: boolean
}

export interface KyselyOptions {
  /** The `CompiledQuery` export of the `kysely` package of the app. */
  CompiledQuery: { raw(sql: string, parameters?: unknown[]): unknown }
  dialect: Dialect
}

/**
 * An executor on a Kysely database. Give it a Kysely transaction to run in that transaction:
 * the dual write uses this.
 *
 *   kyselyExecutor(db, { CompiledQuery, dialect: 'postgres' })
 */
export function kyselyExecutor(db: KyselyLike, options: KyselyOptions): Executor {
  const { CompiledQuery, dialect } = options
  const session = (target: KyselyLike): Session => ({
    async query(sql, params): Promise<QueryResult> {
      const result = await target.executeQuery(CompiledQuery.raw(sql, [...params]) as never)
      return { rows: result.rows as Row[], affected: Number(result.numAffectedRows ?? 0) }
    },
  })
  if (db.isTransaction) return inTransaction(dialect, session(db))
  const direct = session(db)
  return {
    dialect,
    query: (sql, params = []) => direct.query(sql, params),
    transaction: fn =>
      db.transaction().execute(trx => fn(inTransaction(dialect, session(trx as KyselyLike)))),
  }
}
