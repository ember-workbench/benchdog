import { AsyncLocalStorage } from 'node:async_hooks'

import type { Statement } from '@benchdog-ts/migrate/compiler'

import { MigrateError } from './errors.js'
import type { Dialect, Executor, QueryResult, Row } from './executor.js'

/** A number from a count or a bigint column. The drivers give a number, a string or a BigInt. */
export function num(value: unknown): number {
  return value == null ? 0 : Number(value)
}

/** A number, or null when the column is NULL. */
export function numOrNull(value: unknown): number | null {
  return value == null ? null : Number(value)
}

/**
 * The database of the app, through an executor. The ledger SQL of this package uses `?` for
 * each parameter. A manifest statement has the placeholders of its driver.
 *
 * In `transaction`, each call of the same async flow goes to the transaction. The callers do
 * not pass the transaction from function to function.
 */
export class Db {
  readonly #executor: Executor
  readonly #current = new AsyncLocalStorage<Executor>()

  constructor(executor: Executor) {
    this.#executor = executor
  }

  /** The executor of the transaction of this flow, or the executor of the database. */
  get executor(): Executor {
    return this.#current.getStore() ?? this.#executor
  }

  get dialect(): Dialect {
    return this.#executor.dialect
  }

  /** Rows as objects. */
  async select(sql: string, binds: readonly unknown[] = []): Promise<Row[]> {
    return (await this.executor.query(this.#prepare(sql), binds)).rows
  }

  async first(sql: string, binds: readonly unknown[] = []): Promise<Row | undefined> {
    return (await this.select(sql, binds))[0]
  }

  /** The first value of the first row. */
  async value(sql: string, binds: readonly unknown[] = []): Promise<unknown> {
    const row = await this.first(sql, binds)
    return row === undefined ? undefined : Object.values(row)[0]
  }

  /** The number of rows that the statement changed. */
  async exec(sql: string, binds: readonly unknown[] = []): Promise<number> {
    return (await this.executor.query(this.#prepare(sql), binds)).affected
  }

  /** Runs a statement as it is, with no parameters: the SQL of a trigger or of a migration. */
  async raw(sql: string): Promise<void> {
    await this.executor.query(sql)
  }

  /** Runs a statement of a manifest. `values` has a value for each parameter name. */
  run(statement: Statement, values: Record<string, unknown> = {}): Promise<QueryResult> {
    const binds = statement.binds.map(name => {
      if (!(name in values)) throw new MigrateError(`The statement needs a value for ${name}.`)
      return values[name]
    })
    return this.executor.query(statement.sql, binds)
  }

  /** Runs `fn` in a transaction. In a transaction, it is a savepoint. */
  transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.executor.transaction(tx => this.#current.run(tx, fn))
  }

  /** Runs `fn` on the executor of the caller, for example the transaction of a write. */
  using<T>(executor: Executor, fn: () => Promise<T>): Promise<T> {
    return this.#current.run(executor, fn)
  }

  async tableExists(name: string): Promise<boolean> {
    const sql = {
      postgres:
        'SELECT 1 FROM information_schema.tables WHERE table_schema = ANY (current_schemas(false)) AND table_name = ?',
      mysql:
        'SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?',
      sqlite: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
    }[this.dialect]
    return (await this.first(sql, [name])) !== undefined
  }

  async columnExists(table: string, column: string): Promise<boolean> {
    const sql = {
      postgres:
        'SELECT 1 FROM information_schema.columns WHERE table_schema = ANY (current_schemas(false)) AND table_name = ? AND column_name = ?',
      mysql:
        'SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?',
      sqlite: 'SELECT 1 FROM pragma_table_info(?) WHERE name = ?',
    }[this.dialect]
    return (await this.first(sql, [table, column])) !== undefined
  }

  /** `?` becomes `$1`, `$2` on PostgreSQL. */
  #prepare(sql: string): string {
    if (this.dialect !== 'postgres') return sql
    let index = 0
    return sql.replace(/\?/g, () => `$${++index}`)
  }
}
