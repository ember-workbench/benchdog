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

type Pair = { field: string; lower: string; column: string }

/** The values that one call of `extract` checks once and then uses in each step. */
interface Context {
  options: ExtractOptions
  client: SalesforceClient
  db: Db
  dialect: Executor['dialect']
  object: string
  table: string
  idColumn: string
  modstamp: string | null
  pairs: Pair[]
  columns: string[]
  name: string
  result: ExtractResult
}

/** The fields and the columns of the mapping. */
function readMapping(
  options: ExtractOptions,
  dialect: Executor['dialect'],
  idColumn: string,
): { pairs: Pair[]; columns: string[] } {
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
  return { pairs, columns }
}

/** Checks the pageSize, the where condition and the name of the checkpoint. */
function readName(options: ExtractOptions, object: string): string {
  if (options.pageSize !== undefined) positiveInteger(options.pageSize, 'pageSize')
  if (options.where !== undefined && (typeof options.where !== 'string' || !options.where.trim())) {
    throw new OptionError('The where option of the extract is empty.')
  }
  const name = options.name ?? `${object}:${options.table}`
  if (name.length > 255) throw new OptionError('The name of the checkpoint is too long.')
  return name
}

/** Checks the options. The checkpoint is not read yet, so the result has the first values. */
function createContext(options: ExtractOptions): Context {
  const { client, executor } = options
  const { dialect } = executor
  const object = salesforceName(options.object, 'object')
  const table = quoteTable(dialect, options.table)
  const idColumn = quoteName(dialect, options.idColumn)
  const modstamp =
    options.modstampField === null
      ? null
      : salesforceName(options.modstampField ?? 'SystemModstamp')
  const { pairs, columns } = readMapping(options, dialect, idColumn)
  const name = readName(options, object)
  const result: ExtractResult = {
    name,
    jobId: null,
    rows: 0,
    totalRows: 0,
    pages: 0,
    done: false,
    paused: false,
    pauseReason: null,
    resumed: false,
    highWater: null,
  }
  return {
    options,
    client,
    db: new Db(executor),
    dialect,
    object,
    table,
    idColumn,
    modstamp,
    pairs,
    columns,
    name,
    result,
  }
}

/** Reads the checkpoint, or makes it when the extract has none. */
async function openCheckpoint(context: Context): Promise<Checkpoint> {
  const { name, options } = context
  const found = await readCheckpoint(options.executor, name)
  if (found !== null) return found
  await context.db.exec(
    `INSERT INTO ${CHECKPOINT_TABLE} (name, rows_done, updated_at) VALUES (?, 0, ?)`,
    [name, timeText(options.now)],
  )
  return { name, jobId: null, locator: null, rowsDone: 0, highWater: null, pendingHighWater: null }
}

async function pause(context: Context): Promise<boolean> {
  const state = await throttleState(context.client, context.options.throttle)
  context.result.paused = state.paused
  context.result.pauseReason = state.reason
  return state.paused
}

/** Gets the job of the checkpoint when the org still has it and it did not fail. */
async function resumeJob(context: Context, checkpoint: Checkpoint): Promise<JobInfo | null> {
  if (checkpoint.jobId === null) return null
  let job: JobInfo | null = null
  try {
    job = await context.client.getQueryJob(checkpoint.jobId)
  } catch (error) {
    if (!(error instanceof SalesforceError) || error.status !== 404) throw error
  }
  if (job !== null && (job.state === 'Failed' || job.state === 'Aborted')) job = null
  context.result.resumed = job !== null
  return job
}

/** The SOQL query of a new job. */
function buildSoql(context: Context, checkpoint: Checkpoint): string {
  const { modstamp, options, pairs } = context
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
  return (
    `SELECT ${select.join(', ')} FROM ${context.object}` +
    (conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '')
  )
}

/** Makes a new query job and writes its id in the checkpoint. */
async function startJob(
  context: Context,
  checkpoint: Checkpoint,
): Promise<{ job: JobInfo; checkpoint: Checkpoint }> {
  const job = await context.client.createQueryJob(buildSoql(context, checkpoint))
  const started = {
    ...checkpoint,
    jobId: job.id,
    locator: null,
    rowsDone: 0,
    pendingHighWater: null,
  }
  await writeCheckpoint(context.db, started, context.options.now)
  context.result.totalRows = 0
  return { job, checkpoint: started }
}

/** Waits for the job. A job that did not complete clears the job of the checkpoint. */
async function completeJob(context: Context, job: JobInfo, checkpoint: Checkpoint): Promise<void> {
  if (job.state === 'JobComplete') return
  const done = await context.client.waitForQueryJob(job.id, context.options)
  if (done.state === 'JobComplete') return
  await writeCheckpoint(
    context.db,
    { ...checkpoint, jobId: null, locator: null },
    context.options.now,
  )
  throw new Error(
    `The query job ${job.id} ended in the state ${done.state}: ${done.errorMessage ?? 'no message'}`,
  )
}

/** The SQL statement that writes one row. */
function insertStatement(context: Context): string {
  const { columns, dialect, idColumn, pairs, table } = context
  const updates = pairs.map(pair => pair.column)
  return (
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${marks(columns.length)}) ` +
    (dialect === 'mysql'
      ? `ON DUPLICATE KEY UPDATE ${updates.map(column => `${column} = VALUES(${column})`).join(', ')}`
      : `ON CONFLICT (${idColumn}) DO UPDATE SET ${updates.map(column => `${column} = excluded.${column}`).join(', ')}`)
  )
}

/** The place of each field in the header of a page. A page with no rows needs none. */
function locateFields(
  context: Context,
  header: readonly string[],
  jobId: string,
): { idAt: number; fieldAt: number[]; stampAt: number } {
  const position = new Map(header.map((field, index) => [field.toLowerCase(), index]))
  const at = (field: string): number => {
    const index = position.get(field.toLowerCase())
    if (index === undefined) {
      throw new OptionError(`The results of the job ${jobId} do not have the field ${field}.`)
    }
    return index
  }
  return {
    idAt: at('Id'),
    fieldAt: context.pairs.map(pair => at(pair.field)),
    stampAt: context.modstamp ? at(context.modstamp) : -1,
  }
}

/** The SQL values of one row of a page. */
function rowValues(
  context: Context,
  row: readonly string[],
  places: { idAt: number; fieldAt: number[] },
): unknown[] {
  const values: unknown[] = [row[places.idAt]]
  context.pairs.forEach((pair, index) => {
    const value = row[places.fieldAt[index] as number] ?? ''
    const convert = context.options.convert?.[pair.field]
    values.push(convert ? convert(value) : value === '' ? null : value)
  })
  return values
}

/** Writes the rows of one page and the checkpoint in one transaction. */
async function writePage(
  context: Context,
  checkpoint: Checkpoint,
  page: { csv: string; locator: string | null; jobId: string },
): Promise<{ checkpoint: Checkpoint; rows: number }> {
  const { db } = context
  const [header = [], ...rows] = parseCsv(page.csv)
  const places =
    rows.length > 0
      ? locateFields(context, header, page.jobId)
      : { idAt: -1, fieldAt: [], stampAt: -1 }
  const insert = insertStatement(context)
  let pending = checkpoint.pendingHighWater
  const next: Checkpoint = { ...checkpoint }
  await db.transaction(async () => {
    for (const row of rows) {
      await db.exec(insert, rowValues(context, row, places))
      if (places.stampAt >= 0) pending = later(pending, row[places.stampAt] ?? '')
    }
    next.rowsDone = checkpoint.rowsDone + rows.length
    next.pendingHighWater = pending
    next.locator = page.locator
    if (page.locator === null) {
      next.jobId = null
      next.highWater = later(checkpoint.highWater, pending ?? '')
      next.pendingHighWater = null
    }
    await writeCheckpoint(db, next, context.options.now)
  })
  return { checkpoint: next, rows: rows.length }
}

/**
 * Copies the records of a Salesforce object to a SQL table with a Bulk API 2.0 query job.
 * It writes each page and the checkpoint in one transaction. After a crash, or a pause, the
 * next call continues from the page after the last page that it wrote.
 */
export async function extract(options: ExtractOptions): Promise<ExtractResult> {
  const context = createContext(options)
  const { result } = context
  let checkpoint = await openCheckpoint(context)
  result.jobId = checkpoint.jobId
  result.totalRows = checkpoint.rowsDone
  result.highWater = checkpoint.highWater
  if (await pause(context)) return result

  // Continue the job of the checkpoint when the org still has it.
  let job = await resumeJob(context, checkpoint)
  if (job === null) ({ job, checkpoint } = await startJob(context, checkpoint))
  result.jobId = job.id
  const jobId = job.id
  await completeJob(context, job, checkpoint)

  for (;;) {
    const page = await context.client.queryResults(jobId, {
      locator: checkpoint.locator,
      maxRecords: options.pageSize,
    })
    const written = await writePage(context, checkpoint, { ...page, jobId })
    checkpoint = written.checkpoint
    result.rows += written.rows
    result.totalRows = checkpoint.rowsDone
    result.pages += 1
    result.highWater = checkpoint.highWater
    if (page.locator === null) {
      result.done = true
      return result
    }
    if (await pause(context)) return result
  }
}
