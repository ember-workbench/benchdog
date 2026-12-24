import { sessionAuth } from './auth.js'
import type { Auth, FetchLike, SessionProvider } from './auth.js'
import { parseCsvRecords } from './csv.js'
import { OptionError, SalesforceError } from './errors.js'
import { positiveInteger, salesforceName } from './identifiers.js'

export type IngestOperation = 'upsert' | 'insert' | 'update' | 'delete'
export type ResultKind = 'successfulResults' | 'failedResults' | 'unprocessedrecords'

/** The states that end a job. */
export const TERMINAL_STATES: readonly string[] = ['JobComplete', 'Failed', 'Aborted']

/** The job as the org gives it. The package reads the fields below and keeps the others. */
export interface JobInfo {
  id: string
  state: string
  object?: string
  operation?: string
  externalIdFieldName?: string
  numberRecordsProcessed?: number
  numberRecordsFailed?: number
  errorMessage?: string
  [name: string]: unknown
}

export interface IngestJobInput {
  object: string
  operation: IngestOperation
  /** The External ID field. An upsert needs it. */
  externalIdFieldName?: string
}

export interface WaitOptions {
  /** The time between two reads of the job state, in milliseconds. */
  pollIntervalMs?: number
  /** The longest wait, in milliseconds. After it, the wait throws. */
  timeoutMs?: number
}

export interface QueryPage {
  /** The CSV of the page, with its header row. */
  csv: string
  /** The locator of the next page, or null at the end. */
  locator: string | null
  /** The `Sforce-NumberOfRecords` header, or null when the org did not send it. */
  numberOfRecords: number | null
}

export interface QueryPageOptions {
  locator?: string | null
  /** The most records in one page. With no value, the org makes the choice. */
  maxRecords?: number
}

export interface ClientOptions {
  /** A JWT bearer `Auth`, or a function that gives a ready session. */
  auth: Auth | SessionProvider
  /**
   * The REST API version, for example the version that the org lists at `/services/data`.
   * It has no default: this package does not guess the versions that an org has.
   */
  apiVersion: string
  fetch?: FetchLike
}

interface RequestOptions {
  body?: string
  contentType?: string
  accept?: string
}

export const DEFAULT_POLL_INTERVAL_MS = 2000
export const DEFAULT_WAIT_TIMEOUT_MS = 600_000

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** A job id or a locator goes into a URL. It has letters, digits, `-` and `_` only. */
function urlToken(value: string, what: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new OptionError(`The ${what} ${JSON.stringify(value)} is not valid.`)
  }
  return value
}

/** A small client for the REST API and the Bulk API 2.0. It uses `fetch`. */
export class SalesforceClient {
  readonly apiVersion: string
  readonly #auth: Auth
  readonly #fetch: FetchLike

  constructor(options: ClientOptions) {
    if (typeof options.apiVersion !== 'string' || !/^\d{1,3}\.\d$/.test(options.apiVersion)) {
      throw new OptionError('The client needs the apiVersion option, for example "NN.0".')
    }
    if (!options.auth) throw new OptionError('The client needs the auth option.')
    this.apiVersion = options.apiVersion
    this.#auth = typeof options.auth === 'function' ? sessionAuth(options.auth) : options.auth
    this.#fetch = options.fetch ?? fetch
  }

  /** The allocations of the org, as the org names them. */
  async limits(): Promise<Record<string, unknown>> {
    return (await this.#json('GET', '/limits')) as Record<string, unknown>
  }

  /** The describe result of an object: its fields and their types. */
  async describe(object: string): Promise<Record<string, unknown>> {
    const name = salesforceName(object, 'object')
    return (await this.#json('GET', `/sobjects/${name}/describe`)) as Record<string, unknown>
  }

  /** Opens an ingest job for CSV with LF line ends. */
  async createIngestJob(input: IngestJobInput): Promise<JobInfo> {
    const body: Record<string, string> = {
      object: salesforceName(input.object, 'object'),
      operation: input.operation,
      contentType: 'CSV',
      lineEnding: 'LF',
    }
    if (!['upsert', 'insert', 'update', 'delete'].includes(input.operation)) {
      throw new OptionError(`The ingest operation ${JSON.stringify(input.operation)} is not valid.`)
    }
    if (input.operation === 'upsert') {
      if (input.externalIdFieldName === undefined) {
        throw new OptionError('An upsert job needs externalIdFieldName.')
      }
      body.externalIdFieldName = salesforceName(input.externalIdFieldName)
    }
    return (await this.#json('POST', '/jobs/ingest', JSON.stringify(body))) as JobInfo
  }

  /** Uploads the CSV of an open ingest job. */
  async uploadIngestData(jobId: string, csv: string): Promise<void> {
    const path = `/jobs/ingest/${urlToken(jobId, 'job id')}/batches`
    await this.#request('PUT', path, { body: csv, contentType: 'text/csv' })
  }

  /** Tells the org that the upload is complete. The org then starts the job. */
  async closeIngestJob(jobId: string): Promise<JobInfo> {
    return this.#setIngestState(jobId, 'UploadComplete')
  }

  async abortIngestJob(jobId: string): Promise<JobInfo> {
    return this.#setIngestState(jobId, 'Aborted')
  }

  async getIngestJob(jobId: string): Promise<JobInfo> {
    return (await this.#json('GET', `/jobs/ingest/${urlToken(jobId, 'job id')}`)) as JobInfo
  }

  /** Reads the job until its state is `JobComplete`, `Failed` or `Aborted`. */
  waitForIngestJob(jobId: string, options: WaitOptions = {}): Promise<JobInfo> {
    return this.#wait(() => this.getIngestJob(jobId), options)
  }

  /** One of the three result lists of an ingest job, as records by header name. */
  async ingestResults(jobId: string, kind: ResultKind): Promise<Record<string, string>[]> {
    if (!['successfulResults', 'failedResults', 'unprocessedrecords'].includes(kind)) {
      throw new OptionError(`The result kind ${JSON.stringify(kind)} is not valid.`)
    }
    const path = `/jobs/ingest/${urlToken(jobId, 'job id')}/${kind}`
    const response = await this.#request('GET', path, { accept: 'text/csv' })
    return parseCsvRecords(await response.text())
  }

  /** Opens a query job. The caller writes the SOQL: this method does not check it. */
  async createQueryJob(soql: string): Promise<JobInfo> {
    const body = JSON.stringify({ operation: 'query', query: soql })
    return (await this.#json('POST', '/jobs/query', body)) as JobInfo
  }

  async getQueryJob(jobId: string): Promise<JobInfo> {
    return (await this.#json('GET', `/jobs/query/${urlToken(jobId, 'job id')}`)) as JobInfo
  }

  waitForQueryJob(jobId: string, options: WaitOptions = {}): Promise<JobInfo> {
    return this.#wait(() => this.getQueryJob(jobId), options)
  }

  /** One page of the results of a query job. */
  async queryResults(jobId: string, options: QueryPageOptions = {}): Promise<QueryPage> {
    const params = new URLSearchParams()
    if (options.locator) params.set('locator', urlToken(options.locator, 'locator'))
    if (options.maxRecords !== undefined) {
      params.set('maxRecords', String(positiveInteger(options.maxRecords, 'maxRecords')))
    }
    const query = params.size > 0 ? `?${params.toString()}` : ''
    const path = `/jobs/query/${urlToken(jobId, 'job id')}/results${query}`
    const response = await this.#request('GET', path, { accept: 'text/csv' })
    const locator = response.headers.get('sforce-locator')
    const count = response.headers.get('sforce-numberofrecords')
    return {
      csv: await response.text(),
      locator: locator === null || locator === '' || locator === 'null' ? null : locator,
      numberOfRecords: count === null || count === '' ? null : Number(count),
    }
  }

  /**
   * Runs a query job to its end and gives each record. It is for a small result: a look-up
   * of ids, or the fields of a compare. It keeps no checkpoint.
   */
  async *queryRecords(
    soql: string,
    options: WaitOptions & { maxRecords?: number } = {},
  ): AsyncGenerator<Record<string, string>> {
    const job = await this.createQueryJob(soql)
    const done = await this.waitForQueryJob(job.id, options)
    if (done.state !== 'JobComplete') {
      throw new SalesforceError(
        200,
        JSON.stringify({ errorCode: done.state, message: done.errorMessage ?? '' }),
        `The query job ${job.id} did not complete`,
      )
    }
    let locator: string | null = null
    do {
      const page: QueryPage = await this.queryResults(job.id, {
        locator,
        maxRecords: options.maxRecords,
      })
      yield* parseCsvRecords(page.csv)
      locator = page.locator
    } while (locator !== null)
  }

  async #setIngestState(jobId: string, state: string): Promise<JobInfo> {
    const path = `/jobs/ingest/${urlToken(jobId, 'job id')}`
    return (await this.#json('PATCH', path, JSON.stringify({ state }))) as JobInfo
  }

  async #wait(read: () => Promise<JobInfo>, options: WaitOptions): Promise<JobInfo> {
    const interval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    const end = Date.now() + (options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS)
    for (;;) {
      const job = await read()
      if (TERMINAL_STATES.includes(job.state)) return job
      if (Date.now() >= end) {
        throw new Error(`The job ${job.id} is in the state ${job.state} after the timeout.`)
      }
      await sleep(interval)
    }
  }

  async #json(method: string, path: string, body?: string): Promise<unknown> {
    const response = await this.#request(method, path, {
      body,
      contentType: body === undefined ? undefined : 'application/json',
      accept: 'application/json',
    })
    const text = await response.text()
    return text === '' ? {} : (JSON.parse(text) as unknown)
  }

  /** Sends a request. After a 401, it gets a new session and sends the request one more time. */
  async #request(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
    let session = await this.#auth.session()
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { authorization: `Bearer ${session.accessToken}` }
      if (options.contentType) headers['content-type'] = options.contentType
      if (options.accept) headers.accept = options.accept
      const url = `${session.instanceUrl}/services/data/v${this.apiVersion}${path}`
      const response = await this.#fetch(url, { method, headers, body: options.body })
      if (response.ok) return response
      const text = await response.text()
      if (response.status === 401 && attempt === 0) {
        session = await this.#auth.refresh()
        continue
      }
      throw new SalesforceError(response.status, text, `${method} ${path} failed`)
    }
  }
}
