import { DatabaseSync } from 'node:sqlite'

import { sql } from 'drizzle-orm'
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { CompiledQuery, Kysely, PostgresDialect, SqliteDialect } from 'kysely'
import pg from 'pg'
import { afterEach, describe, expect, it } from 'vitest'

import {
  Runtime,
  drizzleExecutor,
  kyselyExecutor,
  pgExecutor,
  prismaExecutor,
  sqliteExecutor,
} from '../src/index.js'
import type { Executor, PrismaLike, SqliteLike } from '../src/index.js'
import { splitPlaceholders } from '../src/adapters/drizzle.js'
import { sqliteValue } from '../src/adapters/sqlite.js'
import { givesRows } from '../src/executor.js'
import { ana, compile } from './support.js'
import type { TestDb } from './support.js'

// better-sqlite3 has no types in the workspace. The adapter needs only this part of it.
const sqlite3 = 'better-sqlite3'
const Database = ((await import(sqlite3)) as { default: unknown }).default as new (
  path: string,
) => SqliteLike & { close(): void }

const POSTGRES_URL = process.env.BENCHDOG_TEST_POSTGRES_URL ?? ''
const SCHEMA = 'benchdog_migrate_nodespec_adapters'

/** A Prisma client in the smallest form, on node:sqlite. It has the calls that the adapter uses. */
function fakePrisma(db: DatabaseSync): PrismaLike & { calls: string[] } {
  const calls: string[] = []
  // Prisma runs the interactive transactions of one SQLite connection one at a time.
  let queue: Promise<unknown> = Promise.resolve()
  const client = {
    calls,
    $queryRawUnsafe: (text: string, ...values: unknown[]) => {
      calls.push('query')
      const rows = db.prepare(text).all(...(values as never[])) as Record<string, unknown>[]
      // Prisma gives a BigInt for an integer of SQLite.
      return Promise.resolve(
        rows.map(row =>
          Object.fromEntries(
            Object.entries(row).map(([name, value]) => [
              name,
              typeof value === 'number' && Number.isInteger(value) ? BigInt(value) : value,
            ]),
          ),
        ),
      )
    },
    $executeRawUnsafe: (text: string, ...values: unknown[]) => {
      calls.push('execute')
      return Promise.resolve(Number(db.prepare(text).run(...(values as never[])).changes))
    },
  }
  return {
    ...client,
    $transaction: (fn: (tx: PrismaLike) => Promise<unknown>) => {
      const run = queue.then(async () => {
        db.exec('BEGIN')
        try {
          const result = await fn(client)
          db.exec('COMMIT')
          return result
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      })
      queue = run.catch(() => undefined)
      return run
    },
  }
}

interface Target {
  name: string
  skip: boolean
  open(): Promise<{ executor: Executor; close(): Promise<void> }>
}

const pgTarget = (
  name: string,
  make: (pool: pg.Pool) => Promise<Executor> | Executor,
  more: () => Promise<void> = () => Promise.resolve(),
): Target => ({
  name,
  skip: POSTGRES_URL === '',
  async open() {
    const schema = `${SCHEMA}_${name.replace(/\W+/g, '_')}`
    const pool = new pg.Pool({
      connectionString: POSTGRES_URL,
      options: `-c search_path=${schema}`,
      max: 3,
    })
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await pool.query(`CREATE SCHEMA ${schema}`)
    return {
      executor: await make(pool),
      close: async () => {
        await more()
        await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
        await pool.end()
      },
    }
  },
})

let client: pg.PoolClient | undefined

const TARGETS: Target[] = [
  {
    name: 'node:sqlite',
    skip: false,
    open: () => {
      const db = new DatabaseSync(':memory:')
      return Promise.resolve({
        executor: sqliteExecutor(db),
        close: () => Promise.resolve(db.close()),
      })
    },
  },
  {
    name: 'better-sqlite3',
    skip: false,
    open: () => {
      const db = new Database(':memory:')
      return Promise.resolve({
        executor: sqliteExecutor(db),
        close: () => Promise.resolve(void db.close()),
      })
    },
  },
  {
    name: 'Kysely on better-sqlite3',
    skip: false,
    open: () => {
      const db = new Kysely<unknown>({
        dialect: new SqliteDialect({ database: new Database(':memory:') as never }),
      })
      return Promise.resolve({
        executor: kyselyExecutor(db, { CompiledQuery, dialect: 'sqlite' }),
        close: () => db.destroy(),
      })
    },
  },
  {
    name: 'Drizzle on better-sqlite3',
    skip: false,
    open: () => {
      const raw = new Database(':memory:')
      return Promise.resolve({
        executor: drizzleExecutor(drizzleSqlite(raw), { sql, dialect: 'sqlite' }),
        close: () => Promise.resolve(void raw.close()),
      })
    },
  },
  {
    name: 'Prisma (a client in the smallest form)',
    skip: false,
    open: () => {
      const db = new DatabaseSync(':memory:')
      return Promise.resolve({
        executor: prismaExecutor(fakePrisma(db), { dialect: 'sqlite' }),
        close: () => Promise.resolve(db.close()),
      })
    },
  },
  pgTarget('pg Pool', pool => pgExecutor(pool)),
  pgTarget(
    'pg Client',
    async pool => {
      client = await pool.connect()
      return pgExecutor(client)
    },
    () => Promise.resolve(client?.release()),
  ),
  pgTarget('Kysely on pg', pool =>
    kyselyExecutor(new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) }), {
      CompiledQuery,
      dialect: 'postgres',
    }),
  ),
  pgTarget('Drizzle on pg', pool => drizzleExecutor(drizzlePg(pool), { sql, dialect: 'postgres' })),
]

describe.each(TARGETS)('the executor on $name', ({ skip, open }) => {
  let close: (() => Promise<void>) | undefined
  afterEach(async () => {
    await close?.()
    close = undefined
  })

  const setup = async (): Promise<Executor> => {
    const opened = await open()
    close = opened.close
    await opened.executor.query('CREATE TABLE things (id integer PRIMARY KEY, label varchar(50))')
    return opened.executor
  }
  const p = (executor: Executor, n: number): string =>
    executor.dialect === 'postgres' ? `$${n}` : '?'
  const labels = async (executor: Executor): Promise<unknown[]> =>
    (await executor.query('SELECT label FROM things ORDER BY id')).rows.map(row => row.label)

  it.skipIf(skip)('gives the rows and the count of the changed rows', async () => {
    const executor = await setup()
    const insert = `INSERT INTO things (id, label) VALUES (${p(executor, 1)}, ${p(executor, 2)})`
    expect(await executor.query(insert, [1, "a'?$1"])).toEqual({ rows: [], affected: 1 })
    await executor.query(insert, [2, 'b'])
    const changed = await executor.query(
      `UPDATE things SET label = ${p(executor, 1)} WHERE id >= ${p(executor, 2)}`,
      ['c', 1],
    )
    expect(changed.affected).toBe(2)
    const found = await executor.query(
      `SELECT id, label FROM things WHERE label = ${p(executor, 1)} AND id < ${p(executor, 2)} ORDER BY id`,
      ['c', 2],
    )
    expect(found.affected).toBe(0)
    expect(found.rows.map(row => ({ ...row }))).toEqual([{ id: 1, label: 'c' }])
  })

  it.skipIf(skip)('commits a transaction, and rolls back on an error', async () => {
    const executor = await setup()
    const insert = `INSERT INTO things (id, label) VALUES (${p(executor, 1)}, ${p(executor, 2)})`
    const result = await executor.transaction(async tx => {
      await tx.query(insert, [1, 'kept'])
      // A transaction in a transaction is a savepoint.
      await tx
        .transaction(async inner => {
          await inner.query(insert, [2, 'lost'])
          await inner.query(insert, [2, 'again'])
        })
        .catch(() => undefined)
      await tx.transaction(inner => inner.query(insert, [3, 'inner']))
      return 'done'
    })
    expect(result).toBe('done')
    await expect(
      executor.transaction(async tx => {
        await tx.query(insert, [4, 'lost'])
        throw new Error('stop')
      }),
    ).rejects.toThrow('stop')
    expect(await labels(executor)).toEqual(['kept', 'inner'])
    // Two flows that start a transaction at the same time do not mix.
    await Promise.all(
      [5, 6, 7].map(id => executor.transaction(tx => tx.query(insert, [id, `t${id}`]))),
    )
    expect(await labels(executor)).toEqual(['kept', 'inner', 't5', 't6', 't7'])
  })

  it.skipIf(skip)('serves the ledger and the dual write of a runtime', async () => {
    const executor = await setup()
    const engine = executor.dialect as TestDb['engine']
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { initFiles, STATEMENT_BREAK } = await import('@benchdog-ts/migrate/compiler')
    const dir = mkdtempSync(join(tmpdir(), 'benchdog-adapters-'))
    await executor.query('CREATE TABLE users (id integer PRIMARY KEY, email varchar(255))')
    const [ledger] = initFiles({ migrator: 'sql', store: engine, now: new Date(0) })
    for (const statement of ledger!.content.split(STATEMENT_BREAK)) await executor.query(statement)
    const compiled = compile({ engine, dir } as TestDb, 'sql_normalize_email', {
      id: 'adapter_email',
      edit: text => text.replace('sync: { mode: trigger }', 'sync: { mode: app }'),
    })
    const runtime = new Runtime({ executor, manifests: [compiled.manifest], cacheTtl: 0 })
    runtime.declareDualWrite('adapter_email')
    const control = runtime.control('adapter_email')
    expect(await control.register(ana)).toMatchObject({ phase: 'planned', read_percent: 0 })
    await executor.query('ALTER TABLE users ADD COLUMN email_normalized varchar(320) NULL')
    await runtime.heartbeat()
    await control.advance({ actor: ana })
    await control.advance({ actor: ana })
    await executor.transaction(async tx => {
      await tx.query("INSERT INTO users (id, email) VALUES (1, ' Ana@Example.com ')")
      expect(await runtime.dualWrite(tx, 'adapter_email', 1)).toBe('forward')
    })
    const { rows } = await executor.query('SELECT email_normalized FROM users')
    expect(rows[0]!.email_normalized).toBe('ana@example.com')
    await control.advance({ actor: ana })
    expect(await runtime.backfillRunner('adapter_email', { sleep: () => undefined }).run()).toBe(
      'done',
    )
    expect(await runtime.ledger.job('adapter_email', 'backfill')).toMatchObject({
      status: 'succeeded',
      cursor: '1',
      rows_done: 1,
      rows_total: 1,
    })
    expect(await runtime.ledger.eventsValid('adapter_email')).toBe(true)
  })
})

describe('an executor in the transaction of the app', () => {
  it('runs in a Kysely transaction, with a savepoint for a transaction in it', async () => {
    const db = new Kysely<unknown>({
      dialect: new SqliteDialect({ database: new Database(':memory:') as never }),
    })
    const options = { CompiledQuery, dialect: 'sqlite' as const }
    await kyselyExecutor(db, options).query('CREATE TABLE t (id integer PRIMARY KEY)')
    await db.transaction().execute(async trx => {
      const tx = kyselyExecutor(trx, options)
      await tx.query('INSERT INTO t (id) VALUES (?)', [1])
      await tx
        .transaction(async inner => {
          await inner.query('INSERT INTO t (id) VALUES (2)')
          throw new Error('stop')
        })
        .catch(() => undefined)
    })
    const { rows } = await kyselyExecutor(db, options).query('SELECT id FROM t')
    expect(rows.map(row => row.id)).toEqual([1])
    await db.destroy()
  })

  it.skipIf(POSTGRES_URL === '')('runs in a Drizzle transaction on PostgreSQL', async () => {
    const schema = `${SCHEMA}_drizzle_tx`
    const pool = new pg.Pool({
      connectionString: POSTGRES_URL,
      options: `-c search_path=${schema}`,
    })
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await pool.query(`CREATE SCHEMA ${schema}`)
    const db = drizzlePg(pool)
    const options = { sql, dialect: 'postgres' as const }
    await drizzleExecutor(db, options).query('CREATE TABLE t (id integer PRIMARY KEY)')
    await db
      .transaction(async tx => {
        await drizzleExecutor(tx, options).query('INSERT INTO t (id) VALUES ($1)', [1])
        throw new Error('stop')
      })
      .catch(() => undefined)
    await db.transaction(async tx => {
      const executor = drizzleExecutor(tx, options)
      expect((await executor.query('INSERT INTO t (id) VALUES ($1)', [2])).affected).toBe(1)
    })
    const { rows } = await drizzleExecutor(db, options).query('SELECT id FROM t')
    expect(rows).toEqual([{ id: 2 }])
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await pool.end()
  })
})

describe('the parts of the adapters', () => {
  it('knows a statement that gives rows', () => {
    expect(givesRows('  select 1')).toBe(true)
    expect(givesRows('WITH x AS (SELECT 1) SELECT * FROM x')).toBe(true)
    expect(givesRows('INSERT INTO t (a) VALUES (1) RETURNING id')).toBe(true)
    expect(givesRows('UPDATE t SET a = 1')).toBe(false)
    expect(givesRows('DO $bdm$ BEGIN END $bdm$')).toBe(false)
  })

  it('splits a statement at its placeholders, and not in a quoted text', () => {
    expect(
      splitPlaceholders('SELECT \'?\' , "a?" WHERE a = ? AND b = ?', [1, 2], 'sqlite'),
    ).toEqual({
      parts: ['SELECT \'?\' , "a?" WHERE a = ', ' AND b = ', ''],
      values: [1, 2],
    })
    expect(
      splitPlaceholders("SELECT '$1' WHERE a = $2 AND b = $1 AND c = $10", ['x', 'y'], 'postgres'),
    ).toEqual({
      parts: ["SELECT '$1' WHERE a = ", ' AND b = ', ' AND c = ', ''],
      values: ['y', 'x', undefined],
    })
    expect(splitPlaceholders('SELECT `a?` FROM t WHERE k = ?', [3], 'mysql').values).toEqual([3])
  })

  it('binds a boolean and a date on SQLite', () => {
    expect([true, false, undefined, null, 'a', 2].map(sqliteValue)).toEqual([
      1,
      0,
      null,
      null,
      'a',
      2,
    ])
    expect(sqliteValue(new Date(0))).toBe('1970-01-01T00:00:00.000Z')
  })

  it('uses the two raw calls of Prisma, and gives numbers for BigInt values', async () => {
    const db = new DatabaseSync(':memory:')
    const prisma = fakePrisma(db)
    const executor = prismaExecutor(prisma, { dialect: 'sqlite' })
    await executor.query('CREATE TABLE t (id integer PRIMARY KEY, big text)')
    await executor.query('INSERT INTO t (id, big) VALUES (?, ?)', [7, 'x'])
    expect((await executor.query('SELECT id, big FROM t')).rows).toEqual([{ id: 7, big: 'x' }])
    expect(prisma.calls).toEqual(['execute', 'execute', 'query'])
    // The client of an interactive transaction has no $transaction: a savepoint does the work.
    const { $transaction: _none, ...tx } = prisma
    db.exec('BEGIN')
    const inner = prismaExecutor(tx, { dialect: 'sqlite' })
    await inner
      .transaction(async sp => {
        await sp.query('INSERT INTO t (id) VALUES (8)')
        throw new Error('stop')
      })
      .catch(() => undefined)
    db.exec('COMMIT')
    expect((await executor.query('SELECT count(*) AS n FROM t')).rows).toEqual([{ n: 1 }])
  })
})
