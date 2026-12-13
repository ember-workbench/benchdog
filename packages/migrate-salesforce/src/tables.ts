import { Db } from '@benchdog-ts/migrate-node'
import type { Dialect, Executor } from '@benchdog-ts/migrate-node'

export const CHECKPOINT_TABLE = 'bdm_sf_checkpoints'
export const OUTBOX_TABLE = 'bdm_sf_outbox'
export const JOBS_TABLE = 'bdm_sf_jobs'

const SERIAL: Record<Dialect, string> = {
  sqlite: 'integer PRIMARY KEY AUTOINCREMENT',
  postgres: 'bigserial PRIMARY KEY',
  mysql: 'bigint NOT NULL AUTO_INCREMENT PRIMARY KEY',
}

/** `key` is a reserved word on MySQL, so the SQL of the outbox quotes it. */
export function keyColumn(dialect: Dialect): string {
  return dialect === 'mysql' ? '`key`' : '"key"'
}

/** The time as text. The tables keep each time as ISO 8601 text in UTC. */
export function timeText(now?: () => Date): string {
  return (now?.() ?? new Date()).toISOString()
}

/** `?, ?, ?` for a list of values. */
export function marks(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

/** The parts of a list, each with `size` items at most. */
export function chunks<T>(items: readonly T[], size: number): T[][] {
  const parts: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    parts.push(items.slice(index, index + size))
  }
  return parts
}

/** The most values in one `IN (...)` list of the SQL of this package. */
export const SQL_IN_CHUNK = 500

/**
 * Makes the three tables of this package when they are not there: the checkpoints of the
 * extract, the outbox, and the job log. Run it at deploy time, not in a transaction of the app.
 */
export async function ensureTables(executor: Executor): Promise<void> {
  const db = new Db(executor)
  const { dialect } = executor
  await db.raw(
    `CREATE TABLE IF NOT EXISTS ${CHECKPOINT_TABLE} (
      name varchar(255) PRIMARY KEY,
      job_id varchar(64),
      locator varchar(255),
      rows_done bigint NOT NULL DEFAULT 0,
      high_water varchar(40),
      pending_high_water varchar(40),
      updated_at varchar(40) NOT NULL
    )`,
  )
  const index = 'bdm_sf_outbox_pending'
  await db.raw(
    `CREATE TABLE IF NOT EXISTS ${OUTBOX_TABLE} (
      id ${SERIAL[dialect]},
      object varchar(255) NOT NULL,
      ${keyColumn(dialect)} varchar(255) NOT NULL,
      op varchar(16) NOT NULL,
      created_at varchar(40) NOT NULL,
      job_id varchar(64),
      done_at varchar(40),
      error text,
      attempts integer NOT NULL DEFAULT 0${dialect === 'mysql' ? `,\n      KEY ${index} (object, done_at, id)` : ''}
    )`,
  )
  if (dialect !== 'mysql') {
    await db.raw(`CREATE INDEX IF NOT EXISTS ${index} ON ${OUTBOX_TABLE} (object, done_at, id)`)
  }
  await db.raw(
    `CREATE TABLE IF NOT EXISTS ${JOBS_TABLE} (
      job_id varchar(64) PRIMARY KEY,
      object varchar(255) NOT NULL,
      operation varchar(16) NOT NULL,
      state varchar(32) NOT NULL,
      processed bigint NOT NULL DEFAULT 0,
      failed bigint NOT NULL DEFAULT 0,
      errors text,
      created_at varchar(40) NOT NULL,
      finished_at varchar(40)
    )`,
  )
}
