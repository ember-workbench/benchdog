import { resolve } from 'node:path'

import type { Dialect } from '@benchdog-ts/migrate/compiler'

export type Row = Record<string, unknown>

export interface QueryResult {
  rows: Row[]
  /** The number of rows that the statement changed. */
  affected: number
}

/** One session on a database. A statement has the placeholders of its driver. */
export interface Conn {
  dialect: Dialect
  query(sql: string, params?: readonly unknown[]): Promise<QueryResult>
  close(): Promise<void>
}

/** A problem that a tool gives to the agent, with a code. */
export class ToolError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** The dialect of a database URL. */
export function dialectOfUrl(url: string): Dialect {
  if (/^postgres(ql)?:\/\//.test(url)) return 'postgres'
  if (/^mysql:\/\//.test(url)) return 'mysql'
  if (/^(?:sqlite|file):/.test(url)) return 'sqlite'
  throw new ToolError(
    'bad_url',
    'The database URL must start with postgres://, postgresql://, mysql://, sqlite: or file:.',
  )
}

const sqlitePath = (url: string): string => /^(?:sqlite|file):(?:\/\/)?(.*)$/.exec(url)?.[1] ?? ''

const LOCAL = new Set(['', 'localhost', '127.0.0.1', '::1', '[::1]'])
const PORTS: Record<string, string> = { postgres: '5432', mysql: '3306' }

/**
 * The database that a URL names, with no user, no password and no options. Two URLs with the
 * same key are the same database.
 */
export function databaseKey(url: string): string {
  const dialect = dialectOfUrl(url)
  if (dialect === 'sqlite') {
    const path = sqlitePath(url)
    return path === ':memory:' || path === '' ? 'sqlite::memory:' : `sqlite:${resolve(path)}`
  }
  const parsed = new URL(url)
  const host = LOCAL.has(parsed.hostname.toLowerCase())
    ? 'localhost'
    : parsed.hostname.toLowerCase()
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
  return `${dialect}://${host}:${parsed.port || PORTS[dialect]}/${database}`
}

// The drivers are optional. A name in a variable keeps them out of the bundle and the types.
const load = async (name: string): Promise<Record<string, unknown>> => {
  try {
    return (await import(name)) as Record<string, unknown>
  } catch {
    throw new ToolError('driver_missing', `The driver ${name} is not there. Install it.`)
  }
}

interface PgClientLike {
  connect(): Promise<void>
  query(sql: string, params?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>
  end(): Promise<void>
}

interface MysqlConnLike {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>
  end(): Promise<void>
}

interface SqliteLike {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[]
    run(...params: unknown[]): { changes: number | bigint }
  }
  close(): void
}

const READS = /^\s*(?:SELECT|PRAGMA|WITH|EXPLAIN)\b/i

/** A connection to a SQLite database of `node:sqlite`. `path` can be `:memory:`. */
export async function openSqlite(path: string, readOnly: boolean): Promise<Conn> {
  // The bundler removes the `node:` prefix of a literal, and `sqlite` is not a module.
  const name = 'node:sqlite'
  const module = (await import(name)) as unknown as {
    DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => SqliteLike
  }
  const db = new module.DatabaseSync(path, readOnly ? { readOnly: true } : {})
  return {
    dialect: 'sqlite',
    // An async function: an error of the driver is a rejected promise.
    async query(sql, params = []) {
      const statement = db.prepare(sql)
      if (READS.test(sql)) {
        return { rows: statement.all(...params).map(row => ({ ...(row as Row) })), affected: 0 }
      }
      return { rows: [], affected: Number(statement.run(...params).changes) }
    },
    close() {
      db.close()
      return Promise.resolve()
    },
  }
}

/**
 * Opens one session on the database of a URL. A read-only session cannot change the database:
 * PostgreSQL gets `default_transaction_read_only`, SQLite opens the file as read-only, and
 * MySQL gets `SET SESSION TRANSACTION READ ONLY`.
 */
export async function openConn(url: string, options: { readOnly: boolean }): Promise<Conn> {
  const dialect = dialectOfUrl(url)
  if (dialect === 'postgres') {
    const module = await load('pg')
    const pg = (module.default ?? module) as {
      Client: new (config: { connectionString: string }) => PgClientLike
    }
    const client = new pg.Client({ connectionString: url })
    await client.connect()
    if (options.readOnly) await client.query('SET default_transaction_read_only = on')
    return {
      dialect,
      async query(sql, params = []) {
        const result = await client.query(sql, [...params])
        return { rows: result.rows ?? [], affected: result.rowCount ?? 0 }
      },
      close: () => client.end(),
    }
  }
  if (dialect === 'mysql') {
    const module = await load('mysql2/promise')
    const mysql = (module.default ?? module) as {
      createConnection(uri: string): Promise<MysqlConnLike>
    }
    const connection = await mysql.createConnection(url)
    if (options.readOnly) await connection.query('SET SESSION TRANSACTION READ ONLY')
    return {
      dialect,
      async query(sql, params = []) {
        const [result] = await connection.query(sql, [...params])
        if (Array.isArray(result)) return { rows: result as Row[], affected: 0 }
        return {
          rows: [],
          affected: Number((result as { affectedRows?: number }).affectedRows ?? 0),
        }
      },
      close: () => connection.end(),
    }
  }
  return openSqlite(sqlitePath(url), options.readOnly)
}
