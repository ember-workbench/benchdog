import { runTransaction, singleConnection } from '../executor.js'
import type { Executor, QueryResult, Row, Session } from '../executor.js'

/** The part of a `mysql2/promise` Connection that the adapter uses. */
export interface MysqlConnectionLike {
  query(sql: string, values?: unknown[]): Promise<unknown>
}

/** The part of a `mysql2/promise` Pool that the adapter uses. */
export interface MysqlPoolLike extends MysqlConnectionLike {
  getConnection(): Promise<MysqlConnectionLike & { release(): void }>
}

const BEGIN = 'START TRANSACTION'

function session(connection: MysqlConnectionLike): Session {
  return {
    // `query` puts the values in the text. `execute` cannot bind the value of a LIMIT.
    async query(sql, params): Promise<QueryResult> {
      const answer = await connection.query(sql, [...params])
      const result: unknown = Array.isArray(answer) ? answer[0] : answer
      if (Array.isArray(result)) return { rows: result as Row[], affected: 0 }
      const header = (result ?? {}) as { affectedRows?: number }
      return { rows: [], affected: header.affectedRows ?? 0 }
    },
  }
}

const isPool = (db: MysqlConnectionLike | MysqlPoolLike): db is MysqlPoolLike =>
  typeof (db as MysqlPoolLike).getConnection === 'function'

/**
 * An executor on `mysql2/promise`. Give it a Pool in a server: each transaction takes a
 * connection of its own. A Connection runs its transactions one at a time.
 */
export function mysqlExecutor(db: MysqlPoolLike | MysqlConnectionLike): Executor {
  if (!isPool(db)) return singleConnection('mysql', session(db), BEGIN)
  const direct = session(db)
  return {
    dialect: 'mysql',
    query: (sql, params = []) => direct.query(sql, params),
    async transaction(fn) {
      const connection = await db.getConnection()
      try {
        return await runTransaction('mysql', session(connection), fn, BEGIN)
      } finally {
        connection.release()
      }
    },
  }
}
