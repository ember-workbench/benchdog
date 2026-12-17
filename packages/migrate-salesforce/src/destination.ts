import { Db } from '@benchdog-ts/migrate-node'
import type { Executor } from '@benchdog-ts/migrate-node'

import type { IngestOperation, JobInfo, SalesforceClient, WaitOptions } from './client.js'
import { INGEST_NULL, writeCsv } from './csv.js'
import { OptionError, SalesforceError } from './errors.js'
import {
  positiveInteger,
  quoteName,
  quoteTable,
  salesforceName,
  soqlString,
} from './identifiers.js'
import {
  JOBS_TABLE,
  OUTBOX_TABLE,
  SQL_IN_CHUNK,
  chunks,
  keyColumn,
  marks,
  timeText,
} from './tables.js'
import { throttleState } from './throttle.js'
import type { ThrottleOptions } from './throttle.js'

export type OutboxOp = 'upsert' | 'delete'

export interface OutboxEntry {
  /** The API name of the Salesforce object. */
  object: string
  /** The app key of the row. It is the value of the External ID field. */
  key: string | number | bigint
  op: OutboxOp
}

export interface RelayOptions extends WaitOptions {
  client: SalesforceClient
  executor: Executor
  /** The API name of the Salesforce object. The relay takes the outbox rows of this object. */
  object: string
  /** The SQL table of the app rows. It can be `schema.table`. */
  table: string
  /** The SQL column of the app key. */
  keyColumn: string
  /** The External ID field that holds the app key. */
  externalIdField: string
  /** The SQL column for each Salesforce field: `{ name: 'Name' }`. Only these leave SQL. */
  mapping: Record<string, string>
  /** The field of the parent record. The relay sorts the upload by it. */
  parentField?: string
  /** The most outbox rows in one call. It is a choice of this package, not a limit of the org. */
  maxRecordsPerJob?: number
  /** The most bytes in one upload. With no value, the relay does not check the size. */
  maxUploadBytes?: number
  /** The relay leaves a row after this number of failed attempts. */
  maxAttempts?: number
  /** `clear`: a SQL NULL clears the field. `skip`: a SQL NULL leaves the field as it is. */
  nulls?: 'clear' | 'skip'
  /** The most keys in one look-up query of the deletes. */
  lookupChunk?: number
  /** The relay does no work when an allocation is below the floor. */
  throttle?: ThrottleOptions
  now?: () => Date
}

export interface RelayJob {
  id: string
  operation: string
  state: string
  /** True when the call continued a job of an earlier call. */
  resumed: boolean
}

export interface RelayResult {
  paused: boolean
  pauseReason: string | null
  jobs: RelayJob[]
  /** The outbox rows that are now done. */
  done: number
  /** The outbox rows that got an error. They stay for the next call. */
  failed: number
  /** The outbox rows that the org did not process. They stay for the next call. */
  unprocessed: number
  /** The upserts that had no SQL row. They are done: there is no data to send. */
  skipped: number
}

export const DEFAULT_MAX_RECORDS_PER_JOB = 1000
export const DEFAULT_MAX_ATTEMPTS = 5
export const DEFAULT_LOOKUP_CHUNK = 200

interface Pending {
  id: unknown
  key: string
  op: OutboxOp
}

/**
 * Adds a row to the outbox. Call it with the executor of the transaction that writes the app
 * row, so the two commit together. `ensureTables` must run before the first call.
 */
export async function enqueue(
  executor: Executor,
  entry: OutboxEntry,
  options: { now?: () => Date } = {},
): Promise<void> {
  const object = salesforceName(entry.object, 'object')
  if (entry.op !== 'upsert' && entry.op !== 'delete') {
    throw new OptionError(`The outbox op ${JSON.stringify(entry.op)} is not valid.`)
  }
  const key = ['string', 'number', 'bigint'].includes(typeof entry.key) ? String(entry.key) : ''
  if (key === '' || key.length > 255) throw new OptionError('The outbox key is not valid.')
  await new Db(executor).exec(
    `INSERT INTO ${OUTBOX_TABLE} (object, ${keyColumn(executor.dialect)}, op, created_at)
     VALUES (?, ?, ?, ?)`,
    [object, key, entry.op, timeText(options.now)],
  )
}

/** A SQL value as the text of a CSV field. Null stays null: the writer puts the marker. */
function fieldText(value: unknown, column: string): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value)
  }
  throw new OptionError(`The relay cannot send the value of the column ${column}.`)
}

const errorCode = (message: string): string => message.split(':')[0]?.trim() || 'UNKNOWN'

type Line = (string | null)[]
type OutboxRow = { id: unknown; outbox_key: unknown }
type ResultRecord = Record<string, string>
type Outcome = { doneKeys: Set<string>; errors: Map<string, string> }

/** The values that one call of `relay` checks once and then uses in each step. */
interface Context {
  options: RelayOptions
  client: SalesforceClient
  db: Db
  object: string
  table: string
  keyName: string
  keyCol: string
  externalId: string
  fields: { name: string; column: string; field: string }[]
  header: string[]
  parentAt: number
  maxRecords: number
  maxAttempts: number
  lookupChunk: number
  nullMarker: string
  result: RelayResult
}

/** The pending rows of one call, grouped by the app key. */
interface Batch {
  byKey: Map<string, Pending[]>
  upserts: string[]
  deletes: string[]
}

/** The mapping of the relay: the columns, the fields and the header of the CSV. */
function readMapping(
  options: RelayOptions,
  dialect: Executor['dialect'],
  externalId: string,
): { fields: Context['fields']; header: string[] } {
  const pairs = Object.entries(options.mapping ?? {}).map(([column, field]) => ({
    name: column,
    column: quoteName(dialect, column),
    field: salesforceName(field),
  }))
  if (pairs.length === 0) throw new OptionError('The mapping of the relay is empty.')
  const fields = pairs.filter(pair => pair.field.toLowerCase() !== externalId.toLowerCase())
  const header = [externalId, ...fields.map(pair => pair.field)]
  if (new Set(header.map(field => field.toLowerCase())).size !== header.length) {
    throw new OptionError('The mapping of the relay uses a field two times.')
  }
  return { fields, header }
}

/** The index of the parent field in the header, or -1 when the relay has no parent field. */
function parentIndex(parentField: string | undefined, header: readonly string[]): number {
  if (parentField === undefined) return -1
  const parentAt = header.findIndex(field => field.toLowerCase() === parentField.toLowerCase())
  if (parentAt < 0) throw new OptionError('The parentField of the relay is not in the mapping.')
  return parentAt
}

function createContext(options: RelayOptions): Context {
  const { client, executor } = options
  const { dialect } = executor
  const object = salesforceName(options.object, 'object')
  const table = quoteTable(dialect, options.table)
  const keyName = quoteName(dialect, options.keyColumn)
  const externalId = salesforceName(options.externalIdField)
  const { fields, header } = readMapping(options, dialect, externalId)
  const parentAt = parentIndex(options.parentField, header)
  const maxRecords = positiveInteger(
    options.maxRecordsPerJob ?? DEFAULT_MAX_RECORDS_PER_JOB,
    'maxRecordsPerJob',
  )
  const maxAttempts = positiveInteger(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, 'maxAttempts')
  const lookupChunk = positiveInteger(options.lookupChunk ?? DEFAULT_LOOKUP_CHUNK, 'lookupChunk')
  return {
    options,
    client,
    db: new Db(executor),
    object,
    table,
    keyName,
    keyCol: keyColumn(dialect),
    externalId,
    fields,
    header,
    parentAt,
    maxRecords,
    maxAttempts,
    lookupChunk,
    nullMarker: (options.nulls ?? 'clear') === 'clear' ? INGEST_NULL : '',
    result: {
      paused: false,
      pauseReason: null,
      jobs: [],
      done: 0,
      failed: 0,
      unprocessed: 0,
      skipped: 0,
    },
  }
}

/** The Salesforce Id of each key that the org has. One query job for each part of the keys. */
async function lookupIds(context: Context, keys: readonly string[]): Promise<Map<string, string>> {
  const { client, externalId, object, options } = context
  const ids = new Map<string, string>()
  for (const part of chunks(keys, context.lookupChunk)) {
    const soql = `SELECT Id, ${externalId} FROM ${object} WHERE ${externalId} IN (${part.map(soqlString).join(', ')})`
    for await (const record of client.queryRecords(soql, options)) {
      const key = valueOf(record, externalId)
      const id = valueOf(record, 'Id')
      if (key !== undefined && id) ids.set(key, id)
    }
  }
  return ids
}

async function markDone(context: Context, ids: readonly unknown[]): Promise<void> {
  for (const part of chunks(ids, SQL_IN_CHUNK)) {
    await context.db.exec(
      `UPDATE ${OUTBOX_TABLE} SET done_at = ?, error = NULL WHERE id IN (${marks(part.length)})`,
      [timeText(context.options.now), ...part],
    )
  }
}

/** Frees the rows of a job that the relay cannot read, and records the state of the job. */
async function release(
  context: Context,
  job: { id: string; resumed: boolean },
  outcome: { state: string; operation: string },
): Promise<void> {
  const { db, result } = context
  const freed = await db.exec(
    `UPDATE ${OUTBOX_TABLE} SET job_id = NULL WHERE job_id = ? AND done_at IS NULL`,
    [job.id],
  )
  await db.exec(`UPDATE ${JOBS_TABLE} SET state = ?, finished_at = ? WHERE job_id = ?`, [
    outcome.state,
    timeText(context.options.now),
    job.id,
  ])
  result.unprocessed += freed
  result.jobs.push({
    id: job.id,
    operation: outcome.operation,
    state: outcome.state,
    resumed: job.resumed,
  })
}

/**
 * Reads a job that the relay can settle. It returns undefined after it released a job that is
 * missing, open or aborted.
 */
async function loadJob(
  context: Context,
  jobId: string,
  resumed: boolean,
): Promise<{ job: JobInfo; operation: string } | undefined> {
  const { client } = context
  const ref = { id: jobId, resumed }
  let job: JobInfo
  try {
    job = await client.getIngestJob(jobId)
  } catch (error) {
    if (!(error instanceof SalesforceError) || error.status !== 404) throw error
    await release(context, ref, { state: 'Missing', operation: 'unknown' })
    return undefined
  }
  const operation = String(job.operation ?? 'unknown')
  // An open job did not start. The relay cannot know if the upload got to the org.
  if (job.state === 'Open') {
    await client.abortIngestJob(jobId)
    await release(context, ref, { state: 'Aborted', operation })
    return undefined
  }
  if (job.state !== 'JobComplete' && job.state !== 'Failed' && job.state !== 'Aborted') {
    job = await client.waitForIngestJob(jobId, context.options)
  }
  if (job.state === 'Aborted') {
    await release(context, ref, { state: 'Aborted', operation })
    return undefined
  }
  return { job, operation }
}

async function readResults(
  context: Context,
  job: JobInfo,
  jobId: string,
  kind: 'successfulResults' | 'failedResults',
): Promise<ResultRecord[]> {
  try {
    return await context.client.ingestResults(jobId, kind)
  } catch (error) {
    // A job that failed as a whole can have no result lists.
    if (job.state === 'Failed' && error instanceof SalesforceError) return []
    throw error
  }
}

/** Adds the key of each result record to the done keys or to the errors. */
function collectResults(
  results: { successes: ResultRecord[]; failures: ResultRecord[] },
  keyOf: (record: ResultRecord) => string | undefined,
  outcome: Outcome,
): void {
  for (const record of results.successes) {
    const key = keyOf(record)
    if (key !== undefined) outcome.doneKeys.add(key)
  }
  for (const record of results.failures) {
    const key = keyOf(record)
    if (key !== undefined) outcome.errors.set(key, valueOf(record, 'sf__Error') ?? '')
  }
}

/** Finds the keys that the org did and the keys that got an error. */
async function sortResults(
  context: Context,
  input: {
    operation: string
    job: JobInfo
    rows: OutboxRow[]
    results: { successes: ResultRecord[]; failures: ResultRecord[] }
    knownIds?: Map<string, string>
  },
): Promise<Outcome> {
  const outcome: Outcome = { doneKeys: new Set<string>(), errors: new Map<string, string>() }
  const { rows, results, knownIds } = input
  if (input.operation !== 'delete') {
    const field = String(input.job.externalIdFieldName ?? context.externalId)
    collectResults(results, record => valueOf(record, field), outcome)
    return outcome
  }
  // After a crash, the relay looks the ids up again. A key with no record is deleted.
  const ids =
    knownIds ?? (await lookupIds(context, [...new Set(rows.map(row => String(row.outbox_key)))]))
  const keyOfId = new Map([...ids].map(([key, id]) => [id, key]))
  if (knownIds === undefined) {
    for (const row of rows) {
      if (!ids.has(String(row.outbox_key))) outcome.doneKeys.add(String(row.outbox_key))
    }
  }
  collectResults(
    results,
    record => keyOfId.get(valueOf(record, 'sf__Id') || valueOf(record, 'Id') || ''),
    outcome,
  )
  return outcome
}

interface Parts {
  done: unknown[]
  failed: { id: unknown; error: string }[]
  left: unknown[]
}

/** Splits the outbox rows of a job into done, failed and left for the next call. */
function partitionRows(rows: readonly OutboxRow[], job: JobInfo, outcome: Outcome): Parts {
  const parts: Parts = { done: [], failed: [], left: [] }
  for (const row of rows) {
    const key = String(row.outbox_key)
    if (outcome.doneKeys.has(key)) parts.done.push(row.id)
    else if (outcome.errors.has(key)) {
      parts.failed.push({ id: row.id, error: outcome.errors.get(key) as string })
    } else if (job.state === 'Failed') {
      parts.failed.push({ id: row.id, error: `JOB_FAILED:${job.errorMessage ?? 'no message'}` })
    } else parts.left.push(row.id)
  }
  return parts
}

/** The count of each error code. */
function countCodes(errors: ReadonlyMap<string, string>): Record<string, number> {
  const codes: Record<string, number> = {}
  for (const error of errors.values()) codes[errorCode(error)] = (codes[errorCode(error)] ?? 0) + 1
  return codes
}

/** Writes the marks of a settled job on the outbox and on the jobs table. */
async function writeMarks(
  context: Context,
  jobId: string,
  input: { parts: Parts; jobRow: unknown[] },
): Promise<void> {
  const { db } = context
  const { done, failed, left } = input.parts
  await db.transaction(async () => {
    await markDone(context, done)
    for (const row of failed) {
      await db.exec(
        `UPDATE ${OUTBOX_TABLE} SET job_id = NULL, error = ?, attempts = attempts + 1 WHERE id = ?`,
        [row.error, row.id],
      )
    }
    for (const part of chunks(left, SQL_IN_CHUNK)) {
      await db.exec(
        `UPDATE ${OUTBOX_TABLE} SET job_id = NULL WHERE id IN (${marks(part.length)})`,
        part,
      )
    }
    await db.exec(
      `UPDATE ${JOBS_TABLE} SET state = ?, processed = ?, failed = ?, errors = ?, finished_at = ?
       WHERE job_id = ?`,
      [...input.jobRow, jobId],
    )
  })
}

/** Reads the results of a job and marks its outbox rows. */
async function settle(
  context: Context,
  jobId: string,
  resumed: boolean,
  knownIds?: Map<string, string>,
): Promise<void> {
  const loaded = await loadJob(context, jobId, resumed)
  if (loaded === undefined) return
  const { job, operation } = loaded
  const successes = await readResults(context, job, jobId, 'successfulResults')
  const failures = await readResults(context, job, jobId, 'failedResults')
  const rows = (await context.db.select(
    `SELECT id, ${context.keyCol} AS outbox_key FROM ${OUTBOX_TABLE} WHERE job_id = ? AND done_at IS NULL`,
    [jobId],
  )) as OutboxRow[]
  const outcome = await sortResults(context, {
    operation,
    job,
    rows,
    results: { successes, failures },
    knownIds,
  })
  const parts = partitionRows(rows, job, outcome)
  const jobRow = [
    job.state,
    Number(job.numberRecordsProcessed ?? successes.length + failures.length),
    Number(job.numberRecordsFailed ?? failures.length),
    JSON.stringify(countCodes(outcome.errors)),
    timeText(context.options.now),
  ]
  await writeMarks(context, jobId, { parts, jobRow })
  const { result } = context
  result.done += parts.done.length
  result.failed += parts.failed.length
  result.unprocessed += parts.left.length
  result.jobs.push({ id: jobId, operation, state: job.state, resumed })
}

/** Writes the job id on the outbox rows. It returns false when another relay took a row. */
async function claimRows(
  context: Context,
  job: { id: string; operation: IngestOperation },
  ids: readonly unknown[],
): Promise<boolean> {
  const { db } = context
  return db.transaction(async () => {
    let count = 0
    for (const part of chunks(ids, SQL_IN_CHUNK)) {
      count += await db.exec(
        `UPDATE ${OUTBOX_TABLE} SET job_id = ? WHERE id IN (${marks(part.length)})
         AND job_id IS NULL AND done_at IS NULL`,
        [job.id, ...part],
      )
    }
    if (count !== ids.length) {
      await db.exec(`UPDATE ${OUTBOX_TABLE} SET job_id = NULL WHERE job_id = ?`, [job.id])
      return false
    }
    await db.exec(
      `INSERT INTO ${JOBS_TABLE} (job_id, object, operation, state, created_at) VALUES (?, ?, ?, ?, ?)`,
      [job.id, context.object, job.operation, 'Open', timeText(context.options.now)],
    )
    return true
  })
}

/** Opens a job, writes its id on the outbox rows, uploads the CSV and settles the job. */
async function runJob(
  context: Context,
  upload: {
    operation: IngestOperation
    csv: string
    ids: readonly unknown[]
    knownIds?: Map<string, string>
  },
): Promise<void> {
  const { client, object, externalId } = context
  const { operation } = upload
  const job = await client.createIngestJob({
    object,
    operation,
    externalIdFieldName: operation === 'upsert' ? externalId : undefined,
  })
  const claimed = await claimRows(context, { id: job.id, operation }, upload.ids)
  // Another relay took a row. This call sends nothing: the next call takes what is left.
  if (!claimed) {
    await client.abortIngestJob(job.id)
    return
  }
  await client.uploadIngestData(job.id, upload.csv)
  await client.closeIngestJob(job.id)
  await settle(context, job.id, false, upload.knownIds)
}

/** Takes the pending rows in order. The last op of a key is the op that goes to the org. */
async function takePending(context: Context): Promise<Batch> {
  const rows = (
    await context.db.select(
      `SELECT id, ${context.keyCol} AS outbox_key, op FROM ${OUTBOX_TABLE} WHERE object = ?
       AND done_at IS NULL AND job_id IS NULL AND attempts < ? ORDER BY id LIMIT ${context.maxRecords}`,
      [context.object, context.maxAttempts],
    )
  ).map(row => ({ id: row.id, key: String(row.outbox_key), op: row.op as OutboxOp }))
  const byKey = new Map<string, Pending[]>()
  for (const row of rows) byKey.set(row.key, [...(byKey.get(row.key) ?? []), row])
  const upserts: string[] = []
  const deletes: string[] = []
  for (const [key, group] of byKey) {
    ;((group.at(-1) as Pending).op === 'delete' ? deletes : upserts).push(key)
  }
  return { byKey, upserts, deletes }
}

const idsOf = (batch: Batch, keys: readonly string[]): unknown[] =>
  keys.flatMap(key => (batch.byKey.get(key) ?? []).map(row => row.id))

/** Reads the SQL rows of the keys as they are now. A key with no SQL row has no record. */
async function readRecords(context: Context, keys: readonly string[]): Promise<Map<string, Line>> {
  const { db, fields, keyName, table } = context
  const records = new Map<string, Line>()
  const select = [keyName, ...fields.map(pair => pair.column)]
    .map((column, index) => `${column} AS c${index}`)
    .join(', ')
  for (const part of chunks(keys, SQL_IN_CHUNK)) {
    const rows = await db.select(
      `SELECT ${select} FROM ${table} WHERE ${keyName} IN (${marks(part.length)})`,
      part,
    )
    for (const row of rows) {
      const key = String(row.c0)
      records.set(key, [
        key,
        ...fields.map((pair, index) => fieldText(row[`c${index + 1}`], pair.name)),
      ])
    }
  }
  return records
}

/** A stable sort: the records of one parent go together, in the order of the outbox. */
function sortByParent(lines: Line[], parentAt: number): Line[] {
  return lines
    .map((line, index) => ({ line, index }))
    .sort((a, b) => {
      const left = a.line[parentAt] ?? ''
      const right = b.line[parentAt] ?? ''
      return left < right ? -1 : left > right ? 1 : a.index - b.index
    })
    .map(item => item.line)
}

/** Cuts the records until the CSV is not larger than maxUploadBytes. */
function fitUpload(context: Context, input: Line[], maxUploadBytes: number): Line[] {
  const { header, nullMarker } = context
  let lines = input
  positiveInteger(maxUploadBytes, 'maxUploadBytes')
  while (
    lines.length > 0 &&
    Buffer.byteLength(writeCsv(header, lines, { nullMarker })) > maxUploadBytes
  ) {
    lines = lines.slice(0, Math.max(Math.floor(lines.length / 2), lines.length > 1 ? 1 : 0))
  }
  if (lines.length === 0) throw new OptionError('One record is larger than maxUploadBytes.')
  return lines
}

/** The upserts: read the SQL rows as they are now. */
async function sendUpserts(context: Context, batch: Batch): Promise<void> {
  const { upserts } = batch
  const { options, parentAt } = context
  const records = await readRecords(context, upserts)
  const missing = upserts.filter(key => !records.has(key))
  if (missing.length > 0) {
    await markDone(context, idsOf(batch, missing))
    context.result.skipped += idsOf(batch, missing).length
  }
  let lines = upserts.filter(key => records.has(key)).map(key => records.get(key) as Line)
  if (parentAt >= 0) lines = sortByParent(lines, parentAt)
  if (options.maxUploadBytes !== undefined) {
    lines = fitUpload(context, lines, options.maxUploadBytes)
  }
  if (lines.length === 0) return
  const keys = lines.map(line => line[0] as string)
  const csv = writeCsv(context.header, lines, { nullMarker: context.nullMarker })
  await runJob(context, { operation: 'upsert', csv, ids: idsOf(batch, keys) })
}

/** The deletes: find the Salesforce Id of each key. A key with no record is done. */
async function sendDeletes(context: Context, batch: Batch): Promise<void> {
  const { deletes } = batch
  const ids = await lookupIds(context, deletes)
  const gone = deletes.filter(key => !ids.has(key))
  if (gone.length > 0) {
    await markDone(context, idsOf(batch, gone))
    context.result.done += idsOf(batch, gone).length
  }
  const found = deletes.filter(key => ids.has(key))
  if (found.length === 0) return
  const csv = writeCsv(
    ['Id'],
    found.map(key => [ids.get(key) as string]),
    { nullMarker: '' },
  )
  await runJob(context, { operation: 'delete', csv, ids: idsOf(batch, found), knownIds: ids })
}

/**
 * Sends the pending outbox rows of one object to Salesforce. An upsert reads the SQL row as
 * it is now and goes into a Bulk upsert job on the External ID field. A delete finds the
 * Salesforce Id by the External ID and goes into a Bulk delete job.
 *
 * The relay writes the job id on the outbox rows before the upload. After a crash, the next
 * call finds the job id, reads the results of that job, and does not upload the rows again.
 */
export async function relay(options: RelayOptions): Promise<RelayResult> {
  const context = createContext(options)
  const { client, db, object, result } = context

  const throttle = await throttleState(client, options.throttle)
  if (throttle.paused) return { ...result, paused: true, pauseReason: throttle.reason }

  // 1. Finish the jobs of an earlier call.
  const open = await db.select(
    `SELECT DISTINCT job_id FROM ${OUTBOX_TABLE} WHERE object = ? AND job_id IS NOT NULL
     AND done_at IS NULL ORDER BY job_id`,
    [object],
  )
  for (const row of open) await settle(context, String(row.job_id), true)

  // 2. Take the pending rows in order.
  const batch = await takePending(context)
  if (batch.byKey.size === 0) return result
  // 3. The upserts, then 4. the deletes.
  if (batch.upserts.length > 0) await sendUpserts(context, batch)
  if (batch.deletes.length > 0) await sendDeletes(context, batch)
  return result
}

/** The value of a field of a result record. The header can have another letter case. */
function valueOf(record: Record<string, string>, field: string): string | undefined {
  if (field in record) return record[field]
  const lower = field.toLowerCase()
  for (const [name, value] of Object.entries(record)) {
    if (name.toLowerCase() === lower) return value
  }
  return undefined
}
