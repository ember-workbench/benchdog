import { mysqlExecutor } from './adapters/mysql.js'
import type { MysqlPoolLike } from './adapters/mysql.js'
import { pgExecutor } from './adapters/pg.js'
import type { PgPoolLike } from './adapters/pg.js'
import { sqliteExecutor } from './adapters/sqlite.js'
import type { SqliteLike } from './adapters/sqlite.js'
import { MigrateError } from './errors.js'
import type { Executor } from './executor.js'

/** A connection that the command line made from a URL. */
export interface Connection {
  executor: Executor
  close(): Promise<void>
}

// The drivers are optional. A name in a variable keeps them out of the bundle and the types.
const load = async (name: string): Promise<Record<string, unknown>> => {
  try {
    return (await import(name)) as Record<string, unknown>
  } catch (error) {
    throw new MigrateError(`The driver ${name} is not there. Add it to the app.`, { cause: error })
  }
}

/**
 * Connects to the database of a URL: `postgres://` and `postgresql://` with `pg`, `mysql://`
 * with `mysql2`, and `sqlite:` or `file:` with `node:sqlite` (or better-sqlite3).
 */
export async function connect(url: string): Promise<Connection> {
  if (/^postgres(ql)?:\/\//.test(url)) {
    const module = await load('pg')
    const pg = (module.default ?? module) as {
      Pool: new (config: { connectionString: string }) => PgPoolLike & { end(): Promise<void> }
    }
    const pool = new pg.Pool({ connectionString: url })
    return { executor: pgExecutor(pool), close: () => pool.end() }
  }
  if (/^mysql:\/\//.test(url)) {
    const module = await load('mysql2/promise')
    const mysql = (module.default ?? module) as {
      createPool(uri: string): MysqlPoolLike & { end(): Promise<void> }
    }
    const pool = mysql.createPool(url)
    return { executor: mysqlExecutor(pool), close: () => pool.end() }
  }
  const sqlite = /^(?:sqlite|file):(?:\/\/)?(.+)$/.exec(url)
  if (sqlite) {
    const path = sqlite[1]!
    let db: SqliteLike & { close(): void }
    try {
      const module = (await load('node:sqlite')) as {
        DatabaseSync: new (path: string) => SqliteLike & { close(): void }
      }
      db = new module.DatabaseSync(path)
    } catch {
      const module = await load('better-sqlite3')
      const Database = (module.default ?? module) as new (
        path: string,
      ) => SqliteLike & { close(): void }
      db = new Database(path)
    }
    return {
      executor: sqliteExecutor(db),
      close: () => {
        db.close()
        return Promise.resolve()
      },
    }
  }
  throw new MigrateError(
    'The database URL must start with postgres://, postgresql://, mysql://, sqlite: or file:.',
  )
}
