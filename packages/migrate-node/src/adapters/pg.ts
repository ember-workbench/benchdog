import { runTransaction, singleConnection } from '../executor.js'
import type { Executor, QueryResult, Row, Session } from '../executor.js'

interface PgResult {
  rows: unknown[]
  rowCount?: number | null
  command?: string
}

/** The part of a `pg` Client or PoolClient that the adapter uses. */
export interface PgClientLike {
  query(text: string, values?: unknown[]): Promise<PgResult>
}

/** The part of a `pg` Pool that the adapter uses. */
export interface PgPoolLike extends PgClientLike {
  connect(): Promise<PgClientLike & { release(error?: Error | boolean): void }>
  readonly totalCount: number
}

function session(client: PgClientLike): Session {
  return {
    async query(sql, params): Promise<QueryResult> {
      // With no values, `pg` uses the simple protocol. A `DO` block needs no parameters.
      const result = await (params.length > 0 ? client.query(sql, [...params]) : client.query(sql))
      // For a SELECT, `rowCount` is the number of rows that it gives.
      const affected = result.command === 'SELECT' ? 0 : (result.rowCount ?? 0)
      return { rows: (result.rows ?? []) as Row[], affected }
    },
  }
}

const isPool = (db: PgClientLike | PgPoolLike): db is PgPoolLike =>
  'totalCount' in db && typeof (db as PgPoolLike).connect === 'function'

/**
 * An executor on node-postgres (`pg`). Give it a Pool in a server: each transaction takes a
 * client of its own. A Client or a PoolClient has one connection, so its transactions run one
 * at a time.
 */
export function pgExecutor(db: PgPoolLike | PgClientLike): Executor {
  if (!isPool(db)) return singleConnection('postgres', session(db))
  const direct = session(db)
  return {
    dialect: 'postgres',
    query: (sql, params = []) => direct.query(sql, params),
    async transaction(fn) {
      const client = await db.connect()
      try {
        return await runTransaction('postgres', session(client), fn)
      } finally {
        client.release()
      }
    },
  }
}
