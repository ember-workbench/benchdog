import { DatabaseSync } from 'node:sqlite'

import { pgExecutor, sqliteExecutor } from '@benchdog-ts/migrate-node'
import type { Executor } from '@benchdog-ts/migrate-node'
import pg from 'pg'

import { SalesforceClient, ensureTables, jwtBearerAuth } from '../src/index.js'
import {
  API_VERSION,
  CLIENT_ID,
  FakeSalesforce,
  TEST_PRIVATE_KEY,
  USERNAME,
} from './fake-salesforce.js'

/**
 * The tests run on SQLite each time. They run on PostgreSQL when BENCHDOG_TEST_POSTGRES_URL
 * is set. No MySQL server is in the workspace, so no test runs on MySQL.
 */
export type Engine = 'sqlite' | 'postgres'

const POSTGRES_URL = process.env.BENCHDOG_TEST_POSTGRES_URL ?? ''

export const ENGINES: { engine: Engine; skip: boolean }[] = [
  { engine: 'sqlite', skip: false },
  { engine: 'postgres', skip: POSTGRES_URL === '' },
]

export interface TestDb {
  engine: Engine
  executor: Executor
  /** Runs a statement with no parameters and gives its rows. */
  sql(text: string): Promise<Record<string, unknown>[]>
  close(): Promise<void>
}

/**
 * Opens a database with the tables of this package and two app tables. On PostgreSQL, the
 * tables are in a schema of their own, and `close` drops the schema.
 */
export async function openDb(engine: Engine, name: string): Promise<TestDb> {
  let executor: Executor
  let end: () => Promise<void>
  if (engine === 'sqlite') {
    const db = new DatabaseSync(':memory:')
    executor = sqliteExecutor(db)
    end = () => Promise.resolve(db.close())
  } else {
    const schema = `benchdog_migrate_sfspec_${name}`
    const admin = new pg.Client({ connectionString: POSTGRES_URL })
    await admin.connect()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.query(`CREATE SCHEMA ${schema}`)
    await admin.end()
    const pool = new pg.Pool({
      connectionString: POSTGRES_URL,
      options: `-c search_path=${schema}`,
      max: 4,
    })
    executor = pgExecutor(pool)
    end = async () => {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      await pool.end()
    }
  }
  await ensureTables(executor)
  await executor.query(
    'CREATE TABLE sf_accounts (sf_id varchar(18) PRIMARY KEY, name text, industry text)',
  )
  await executor.query(
    'CREATE TABLE customers (id integer PRIMARY KEY, name text, region text, score integer)',
  )
  return {
    engine,
    executor,
    sql: async text => (await executor.query(text)).rows,
    close: end,
  }
}

/** A fake org and a client that logs in to it with the JWT bearer flow. */
export async function openOrg(): Promise<{ org: FakeSalesforce; client: SalesforceClient }> {
  const org = new FakeSalesforce()
  const url = await org.start()
  const client = new SalesforceClient({
    apiVersion: API_VERSION,
    auth: jwtBearerAuth({
      clientId: CLIENT_ID,
      username: USERNAME,
      privateKey: TEST_PRIVATE_KEY,
      loginUrl: url,
    }),
  })
  return { org, client }
}

/** The options that make the waits of a test short. */
export const FAST = { pollIntervalMs: 1, timeoutMs: 5000 }
