import type { Db } from '@benchdog-ts/migrate-node'

import { TERMINAL_STATES } from './client.js'
import type { JobInfo, SalesforceClient } from './client.js'
import { SalesforceError } from './errors.js'
import type { RelayOptions, RelayResult } from './destination.js'
import { JOBS_TABLE, OUTBOX_TABLE, SQL_IN_CHUNK, chunks, marks, timeText } from './tables.js'

import { soqlString } from './identifiers.js'

type JobRef = { id: string; resumed: boolean }
type OutboxRow = { id: unknown; outbox_key: unknown }
type ResultRecord = Record<string, string>
type Outcome = { doneKeys: Set<string>; errors: Map<string, string> }

/** The values that one call of `relay` checks once and then uses in each step. */
export interface Context {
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

/** The Salesforce Id of each key that the org has. One query job for each part of the keys. */
export async function lookupIds(
  context: Context,
  keys: readonly string[],
): Promise<Map<string, string>> {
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

export async function markDone(context: Context, ids: readonly unknown[]): Promise<void> {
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
  job: JobRef,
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

/** Gets the job from the org. It returns undefined when the org has no such job. */
async function fetchJob(context: Context, jobId: string): Promise<JobInfo | undefined> {
  try {
    return await context.client.getIngestJob(jobId)
  } catch (error) {
    if (!(error instanceof SalesforceError) || error.status !== 404) throw error
    return undefined
  }
}

/**
 * Reads a job that the relay can settle. It returns undefined after it released a job that is
 * missing, open or aborted. A job that is open after the wait is read.
 */
async function loadJob(
  context: Context,
  ref: JobRef,
): Promise<{ job: JobInfo; operation: string } | undefined> {
  const { client } = context
  let job = await fetchJob(context, ref.id)
  if (job === undefined) {
    await release(context, ref, { state: 'Missing', operation: 'unknown' })
    return undefined
  }
  const operation = String(job.operation ?? 'unknown')
  // An open job did not start. The relay cannot know if the upload got to the org.
  if (job.state === 'Open') {
    await client.abortIngestJob(ref.id)
    await release(context, ref, { state: 'Aborted', operation })
    return undefined
  }
  if (!TERMINAL_STATES.includes(job.state)) {
    job = await client.waitForIngestJob(ref.id, context.options)
  }
  if (job.state === 'Aborted') {
    await release(context, ref, { state: 'Aborted', operation })
    return undefined
  }
  return { job, operation }
}

async function readResults(
  context: Context,
  source: { job: JobInfo; id: string },
  kind: 'successfulResults' | 'failedResults',
): Promise<ResultRecord[]> {
  try {
    return await context.client.ingestResults(source.id, kind)
  } catch (error) {
    // A job that failed as a whole can have no result lists.
    if (source.job.state === 'Failed' && error instanceof SalesforceError) return []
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
    const error = outcome.errors.get(key) ?? jobError(job)
    if (outcome.doneKeys.has(key)) parts.done.push(row.id)
    else if (error !== undefined) parts.failed.push({ id: row.id, error })
    else parts.left.push(row.id)
  }
  return parts
}

/** The error of a row that has no result: the message of a job that failed as a whole. */
function jobError(job: JobInfo): string | undefined {
  return job.state === 'Failed' ? `JOB_FAILED:${job.errorMessage ?? 'no message'}` : undefined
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
  input: { parts: Parts; counts: unknown[] },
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
      [...input.counts, timeText(context.options.now), jobId],
    )
  })
}

/** Reads the results of a job and marks its outbox rows. */
export async function settle(
  context: Context,
  ref: JobRef,
  knownIds?: Map<string, string>,
): Promise<void> {
  const jobId = ref.id
  const loaded = await loadJob(context, ref)
  if (loaded === undefined) return
  const { job, operation } = loaded
  const source = { job, id: jobId }
  const successes = await readResults(context, source, 'successfulResults')
  const failures = await readResults(context, source, 'failedResults')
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
  // `finished_at` is read inside `writeMarks`, after the rows: the clock gives `done_at` first.
  const counts = [
    job.state,
    Number(job.numberRecordsProcessed ?? successes.length + failures.length),
    Number(job.numberRecordsFailed ?? failures.length),
    JSON.stringify(countCodes(outcome.errors)),
  ]
  await writeMarks(context, jobId, { parts, counts })
  const { result } = context
  result.done += parts.done.length
  result.failed += parts.failed.length
  result.unprocessed += parts.left.length
  result.jobs.push({ id: jobId, operation, state: job.state, resumed: ref.resumed })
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

const errorCode = (message: string): string => message.split(':')[0]?.trim() || 'UNKNOWN'
