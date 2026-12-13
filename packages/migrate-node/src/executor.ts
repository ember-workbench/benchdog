/** The SQL dialects that the runtime knows. */
export type Dialect = 'postgres' | 'mysql' | 'sqlite'

/** One row of a result: the values by column name. */
export type Row = Record<string, unknown>

export interface QueryResult {
  rows: Row[]
  /** The number of rows that the statement changed. It is 0 for a statement that gives rows. */
  affected: number
}

/**
 * The database of the app, in the smallest form that the runtime needs. Each adapter makes one
 * from a driver or from a query builder.
 *
 * `sql` has the placeholders of the dialect: `$1`, `$2` on PostgreSQL, `?` on MySQL and SQLite.
 */
export interface Executor {
  readonly dialect: Dialect
  query(sql: string, params?: readonly unknown[]): Promise<QueryResult>
  /**
   * Runs `fn` in a transaction, and gives it the executor of that transaction. In a
   * transaction, it makes a savepoint. An error from `fn` rolls back the work of `fn` only.
   */
  transaction<T>(fn: (tx: Executor) => Promise<T>): Promise<T>
}

/** True when the statement gives rows. The adapters that have two calls use it. */
export function givesRows(sql: string): boolean {
  return (
    /^\s*(?:\(\s*)*(SELECT|WITH|VALUES|PRAGMA|SHOW|EXPLAIN)\b/i.test(sql) ||
    /\bRETURNING\b/i.test(sql)
  )
}

/** One connection: the statements of a session go to it in order. */
export interface Session {
  query(sql: string, params: readonly unknown[]): Promise<QueryResult>
}

/**
 * Lets one flow at a time start a transaction on a database that has one connection. A second
 * flow waits for the end of the first transaction.
 */
export class TransactionQueue {
  #tail: Promise<void> = Promise.resolve()

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const before = this.#tail
    let open!: () => void
    this.#tail = new Promise<void>(resolve => (open = resolve))
    await before
    try {
      return await fn()
    } finally {
      open()
    }
  }
}

/**
 * An executor on one connection that is in a transaction. A transaction in it is a savepoint.
 * `depth` is the number of open savepoints.
 */
export function inTransaction(dialect: Dialect, session: Session, depth = 0): Executor {
  return {
    dialect,
    query: (sql, params = []) => session.query(sql, params),
    async transaction(fn) {
      const name = `bdm_sp_${depth + 1}`
      await session.query(`SAVEPOINT ${name}`, [])
      let result
      try {
        result = await fn(inTransaction(dialect, session, depth + 1))
      } catch (error) {
        await session.query(`ROLLBACK TO SAVEPOINT ${name}`, [])
        await session.query(`RELEASE SAVEPOINT ${name}`, [])
        throw error
      }
      await session.query(`RELEASE SAVEPOINT ${name}`, [])
      return result
    },
  }
}

/** Runs `fn` between `begin` and COMMIT on a session. An error gives ROLLBACK. */
export async function runTransaction<T>(
  dialect: Dialect,
  session: Session,
  fn: (tx: Executor) => Promise<T>,
  begin = 'BEGIN',
): Promise<T> {
  await session.query(begin, [])
  let result
  try {
    result = await fn(inTransaction(dialect, session))
  } catch (error) {
    await session.query('ROLLBACK', []).catch(() => undefined)
    throw error
  }
  await session.query('COMMIT', [])
  return result
}

/**
 * An executor on a database that has one connection, for example a SQLite file or one client.
 * It takes a session and gives the transactions one at a time.
 */
export function singleConnection(dialect: Dialect, session: Session, begin = 'BEGIN'): Executor {
  const gate = new TransactionQueue()
  return {
    dialect,
    query: (sql, params = []) => session.query(sql, params),
    transaction: fn => gate.run(() => runTransaction(dialect, session, fn, begin)),
  }
}
