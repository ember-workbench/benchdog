import { givesRows, inTransaction } from '../executor.js'
import type { Dialect, Executor, QueryResult, Row, Session } from '../executor.js'

/** The part of a Prisma client, or of the client of an interactive transaction. */
export interface PrismaLike {
  $queryRawUnsafe(sql: string, ...values: unknown[]): Promise<unknown>
  $executeRawUnsafe(sql: string, ...values: unknown[]): Promise<number>
  $transaction?: unknown
}

export interface PrismaOptions {
  dialect: Dialect
}

/** Prisma gives a BigInt for a bigint column. JSON has no BigInt. */
function plain(value: unknown): unknown {
  if (typeof value !== 'bigint') return value
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : value.toString()
}

const plainRow = (row: Row): Row =>
  Object.fromEntries(Object.entries(row).map(([name, value]) => [name, plain(value)]))

/**
 * An executor on a Prisma client. It uses `$queryRawUnsafe` and `$executeRawUnsafe`: the SQL
 * is from the manifest and from the ledger, and each value is a parameter. Give it the client
 * of an interactive transaction (`prisma.$transaction(async tx => ...)`) to run in it.
 */
export function prismaExecutor(client: PrismaLike, options: PrismaOptions): Executor {
  const { dialect } = options
  const session = (target: PrismaLike): Session => ({
    async query(sql, params): Promise<QueryResult> {
      if (givesRows(sql)) {
        const rows = (await target.$queryRawUnsafe(sql, ...params)) as Row[]
        return { rows: rows.map(plainRow), affected: 0 }
      }
      return { rows: [], affected: await target.$executeRawUnsafe(sql, ...params) }
    },
  })
  const begin = client.$transaction
  if (typeof begin !== 'function') return inTransaction(dialect, session(client))
  const direct = session(client)
  return {
    dialect,
    query: (sql, params = []) => direct.query(sql, params),
    transaction: fn =>
      (begin as (run: (tx: PrismaLike) => Promise<unknown>) => Promise<unknown>).call(client, tx =>
        fn(inTransaction(dialect, session(tx))),
      ) as ReturnType<typeof fn>,
  }
}
