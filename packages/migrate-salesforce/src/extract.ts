import { Db } from '@benchdog-ts/migrate-node'
import type { Executor } from '@benchdog-ts/migrate-node'

import type { JobInfo, SalesforceClient, WaitOptions } from './client.js'
import { parseCsv } from './csv.js'
import { OptionError, SalesforceError } from './errors.js'
import {
  positiveInteger,
  quoteName,
  quoteTable,
  salesforceName,
  soqlDateTime,
} from './identifiers.js'
import { CHECKPOINT_TABLE, marks, timeText } from './tables.js'
import { throttleState } from './throttle.js'
import type { ThrottleOptions } from './throttle.js'

export interface ExtractOptions extends WaitOptions {
  client: SalesforceClient
  executor: Executor
  /** The API name of the Salesforce object. */
  object: string
  /** The SQL table that gets the rows. It can be `schema.table`. */
  table: string
  /** The SQL column for the Salesforce Id. It needs a primary key or a unique index. */
  idColumn: string
  /** The Salesforce field for each SQL column: `{ Name: 'name' }`. Only these reach SQL. */
  mapping: Record<string, string>
  /**
   * A SOQL condition. The developer writes it: it is code, not data. Do not put the text of
   * a user in it. Use `soqlString` for a text value.
   */
  where?: string
  /** The name of the checkpoint. The default is `<object>:<table>`. */
  name?: string
  /** True: get only the records that changed after the high-water mark of the last run. */
  incremental?: boolean
  /** The field of the high-water mark. Null stops the mark. */
  modstampField?: string | null
  /** Moves the high-water mark back by this time, so a late commit is not lost. */
  overlapSeconds?: number
  /** The most records in one page. With no value, the org makes the choice. */
  pageSize?: number
  /** Changes the text of a field into the SQL value. The default is the text, or NULL for ''. */
  convert?: Record<string, (text: string) => unknown>
  /** The extract stops between two pages when an allocation is below the floor. */
  throttle?: ThrottleOptions
  now?: () => Date
}

export interface ExtractResult {
  /** The name of the checkpoint. */
  name: string
  jobId: string | null
  /** The rows that this call wrote. */
  rows: number
  /** The rows of the job, with the rows of the calls before a resume. */
  totalRows: number
  pages: number
  /** True when the job has no more pages. */
  done: boolean
  /** True when the throttle stopped the call. Call again later: it resumes. */
  paused: boolean
  pauseReason: string | null
  /** True when the call continued a job of the checkpoint. */
  resumed: boolean
  /** The high-water mark for the next incremental run. */
  highWater: string | null
}

export interface Checkpoint {
  name: string
  jobId: string | null
  locator: string | null
  rowsDone: number
  highWater: string | null
  pendingHighWater: string | null
}

const text = (value: unknown): string | null => (value == null ? null : String(value))

/** Reads the checkpoint of an extract, or null when it has none. */
export async function readCheckpoint(executor: Executor, name: string): Promise<Checkpoint | null> {
  const row = await new Db(executor).first(
    `SELECT name, job_id, locator, rows_done, high_water, pending_high_water
     FROM ${CHECKPOINT_TABLE} WHERE name = ?`,
    [name],
  )
  if (row === undefined) return null
  return {
    name,
    jobId: text(row.job_id),
    locator: text(row.locator),
    rowsDone: Number(row.rows_done ?? 0),
    highWater: text(row.high_water),
    pendingHighWater: text(row.pending_high_water),
  }
}

async function writeCheckpoint(db: Db, checkpoint: Checkpoint, now?: () => Date): Promise<void> {
  await db.exec(
    `UPDATE ${CHECKPOINT_TABLE} SET job_id = ?, locator = ?, rows_done = ?, high_water = ?,
     pending_high_water = ?, updated_at = ? WHERE name = ?`,
    [
      checkpoint.jobId,
      checkpoint.locator,
      checkpoint.rowsDone,
      checkpoint.highWater,
      checkpoint.pendingHighWater,
      timeText(now),
      checkpoint.name,
    ],
  )
}

/** The later of two times. A text that is not a time does not move the mark. */
function later(mark: string | null, value: string): string | null {
  const time = Date.parse(value)
  if (value === '' || Number.isNaN(time)) return mark
  return mark === null || time > Date.parse(mark) ? new Date(time).toISOString() : mark
}

/**
 * Copies the records of a Salesforce object to a SQL table with a Bulk API 2.0 query job.
 * It writes each page and the checkpoint in one transaction. After a crash, or a pause, the
 * next call continues from the page after the last page that it wrote.
 */
export async function extract(options: ExtractOptions): Promise<ExtractResult> {
  const { client, executor } = options
  const { dialect } = executor
  const object = salesforceName(options.object, 'object')
  const table = quoteTable(dialect, options.table)
  const idColumn = quoteName(dialect, options.idColumn)
  const modstamp =
    options.modstampField === null
      ? null
      : salesforceName(options.modstampField ?? 'SystemModstamp')
  const pairs = Object.entries(options.mapping ?? {}).map(([field, column]) => ({
    field: salesforceName(field),
    lower: field.toLowerCase(),
    column: quoteName(dialect, column),
  }))
  if (pairs.length === 0) throw new OptionError('The mapping of the extract is empty.')
  const columns = [idColumn, ...pairs.map(pair => pair.column)]
  if (new Set(columns.map(column => column.toLowerCase())).size !== columns.length) {
    throw new OptionError('The mapping of the extract uses a column two times.')
  }
  if (options.pageSize !== undefined) positiveInteger(options.pageSize, 'pageSize')
  if (options.where !== undefined && (typeof options.where !== 'string' || !options.where.trim())) {
    throw new OptionError('The where option of the extract is empty.')
  }
  const name = options.name ?? `${object}:${options.table}`
  if (name.length > 255) throw new OptionError('The name of the checkpoint is too long.')

  const db = new Db(executor)
  let checkpoint = await readCheckpoint(executor, name)
  if (checkpoint === null) {
    checkpoint = {
      name,
      jobId: null,
      locator: null,
      rowsDone: 0,
      highWater: null,
      pendingHighWater: null,
    }
    await db.exec(
      `INSERT INTO ${CHECKPOINT_TABLE} (name, rows_done, updated_at) VALUES (?, 0, ?)`,
      [name, timeText(options.now)],
    )
  }

  const result: ExtractResult = {
    name,
    jobId: checkpoint.jobId,
    rows: 0,
    totalRows: checkpoint.rowsDone,
    pages: 0,
    done: false,
    paused: false,
    pauseReason: null,
    resumed: false,
    highWater: checkpoint.highWater,
  }
  const pause = async (): Promise<boolean> => {
    const state = await throttleState(client, options.throttle)
    result.paused = state.paused
    result.pauseReason = state.reason
    return state.paused
  }
  if (await pause()) return result

  // Continue the job of the checkpoint when the org still has it.
  let job: JobInfo | null = null
  if (checkpoint.jobId !== null) {
    try {
      job = await client.getQueryJob(checkpoint.jobId)
    } catch (error) {
      if (!(error instanceof SalesforceError) || error.status !== 404) throw error
    }
    if (job !== null && (job.state === 'Failed' || job.state === 'Aborted')) job = null
    result.resumed = job !== null
  }
  if (job === null) {
    const fields = ['Id', ...pairs.map(pair => pair.field), ...(modstamp ? [modstamp] : [])]
    const seen = new Set<string>()
    const select = fields.filter(field => {
      const lower = field.toLowerCase()
      return seen.has(lower) ? false : (seen.add(lower), true)
    })
    const conditions: string[] = []
    if (options.where !== undefined) conditions.push(`(${options.where})`)
    if (options.incremental && modstamp && checkpoint.highWater !== null) {
      const overlap = (options.overlapSeconds ?? 0) * 1000
      const from = new Date(Date.parse(checkpoint.highWater) - overlap).toISOString()
      conditions.push(`${modstamp} >= ${soqlDateTime(from)}`)
    }
    const soql =
      `SELECT ${select.join(', ')} FROM ${object}` +
      (conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '')
    job = await client.createQueryJob(soql)
    checkpoint = {
      ...checkpoint,
      jobId: job.id,
      locator: null,
      rowsDone: 0,
      pendingHighWater: null,
    }
    await writeCheckpoint(db, checkpoint, options.now)
    result.totalRows = 0
  }
  result.jobId = job.id
  const jobId = job.id
  if (job.state !== 'JobComplete') job = await client.waitForQueryJob(jobId, options)
  if (job.state !== 'JobComplete') {
    await writeCheckpoint(db, { ...checkpoint, jobId: null, locator: null }, options.now)
    throw new Error(
      `The query job ${jobId} ended in the state ${job.state}: ${job.errorMessage ?? 'no message'}`,
    )
  }

  const updates = pairs.map(pair => pair.column)
  const insert =
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${marks(columns.length)}) ` +
    (dialect === 'mysql'
      ? `ON DUPLICATE KEY UPDATE ${updates.map(column => `${column} = VALUES(${column})`).join(', ')}`
      : `ON CONFLICT (${idColumn}) DO UPDATE SET ${updates.map(column => `${column} = excluded.${column}`).join(', ')}`)

  for (;;) {
    const page = await client.queryResults(jobId, {
      locator: checkpoint.locator,
      maxRecords: options.pageSize,
    })
    const [header = [], ...rows] = parseCsv(page.csv)
    const position = new Map(header.map((field, index) => [field.toLowerCase(), index]))
    const at = (field: string): number => {
      const index = position.get(field.toLowerCase())
      if (index === undefined) {
        throw new OptionError(`The results of the job ${jobId} do not have the field ${field}.`)
      }
      return index
    }
    const idAt = rows.length > 0 ? at('Id') : -1
    const fieldAt = rows.length > 0 ? pairs.map(pair => at(pair.field)) : []
    const stampAt = rows.length > 0 && modstamp ? at(modstamp) : -1
    let pending = checkpoint.pendingHighWater
    const next: Checkpoint = { ...checkpoint }
    await db.transaction(async () => {
      for (const row of rows) {
        const values: unknown[] = [row[idAt]]
        pairs.forEach((pair, index) => {
          const value = row[fieldAt[index] as number] ?? ''
          const convert = options.convert?.[pair.field]
          values.push(convert ? convert(value) : value === '' ? null : value)
        })
        await db.exec(insert, values)
        if (stampAt >= 0) pending = later(pending, row[stampAt] ?? '')
      }
      next.rowsDone = checkpoint!.rowsDone + rows.length
      next.pendingHighWater = pending
      next.locator = page.locator
      if (page.locator === null) {
        next.jobId = null
        next.highWater = later(checkpoint!.highWater, pending ?? '')
        next.pendingHighWater = null
      }
      await writeCheckpoint(db, next, options.now)
    })
    checkpoint = next
    result.rows += rows.length
    result.totalRows = next.rowsDone
    result.pages += 1
    result.highWater = next.highWater
    if (page.locator === null) {
      result.done = true
      return result
    }
    if (await pause()) return result
  }
}
