import { createVerify, generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

import { parseCsv, writeCsv } from '../src/index.js'

/**
 * A stand-in for a Salesforce org, for the tests. It keeps the records in memory and gives
 * the REST shapes that this package reads. It is written from the public docs, not from an org.
 */
export type FakeRecord = Record<string, string | null>

interface IngestJob {
  id: string
  state: string
  object: string
  operation: string
  externalIdFieldName?: string
  csv: string | null
  /** The number of reads of the job that still give `InProgress`. */
  polls: number
  successes: string[][]
  failures: string[][]
  unprocessed: string[][]
  header: string[]
  errorMessage?: string
}

interface QueryJob {
  id: string
  state: string
  query: string
  header: string[]
  rows: (string | null)[][]
}

export interface LoggedRequest {
  method: string
  path: string
  body: string
}

export const TEST_KEYS = generateKeyPairSync('rsa', { modulusLength: 2048 })
export const TEST_PRIVATE_KEY = TEST_KEYS.privateKey.export({ type: 'pkcs8', format: 'pem' })
export const API_VERSION = '99.0'
export const CLIENT_ID = 'test-consumer-key'
export const USERNAME = 'integration@example.com'

export class FakeSalesforce {
  readonly objects = new Map<string, Map<string, FakeRecord>>()
  readonly tokens = new Set<string>()
  readonly requests: LoggedRequest[] = []
  readonly ingestJobs = new Map<string, IngestJob>()
  readonly queryJobs = new Map<string, QueryJob>()
  limits: Record<string, unknown> = {
    DailyApiRequests: { Max: 1000, Remaining: 900 },
    DailyBulkV2QueryJobs: { Max: 100, Remaining: 100 },
    SomeFlag: 'not an allocation',
  }
  /** The time of the next write, as the `SystemModstamp` of the record. */
  clock = new Date('2026-12-01T00:00:00.000Z')
  /** The records of one page when the request has no `maxRecords`. */
  pageSize = 2
  /** An ingest job processes this number of records and leaves the others. */
  processOnly: number | null = null
  /** The reads of a job that give `InProgress` before the end state. */
  pollsBeforeDone = 1
  /** The next ingest job fails as a whole. */
  failNextIngestJob = false
  /** A request that this function matches gets the status that it returns. */
  fault: ((request: LoggedRequest) => number | null) | null = null
  url = ''
  #server: Server | null = null
  #next = 0

  async start(): Promise<string> {
    this.#server = createServer((request, response) => {
      this.#handle(request, response).catch(error => {
        response.writeHead(500, { 'content-type': 'text/plain' })
        response.end(String(error))
      })
    })
    await new Promise<void>(resolve => this.#server!.listen(0, '127.0.0.1', resolve))
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
    return this.url
  }

  async stop(): Promise<void> {
    await new Promise(resolve => this.#server?.close(resolve))
  }

  /** The records of an object, in the order of their ids. */
  records(object: string): FakeRecord[] {
    return [...(this.objects.get(object)?.values() ?? [])].sort((a, b) =>
      String(a.Id) < String(b.Id) ? -1 : 1,
    )
  }

  /** Adds a record, as a user of the org does. */
  insert(object: string, fields: FakeRecord): FakeRecord {
    const id = this.#id('001')
    const record: FakeRecord = { ...fields, Id: id, SystemModstamp: this.clock.toISOString() }
    this.#table(object).set(id, record)
    return record
  }

  /** Changes a record, as a user of the org does. */
  update(object: string, id: string, fields: FakeRecord): void {
    const record = this.#table(object).get(id)
    if (!record) throw new Error(`No record ${id}`)
    Object.assign(record, fields, { SystemModstamp: this.clock.toISOString() })
  }

  /** The count of the requests that match. */
  count(method: string, pattern: RegExp): number {
    return this.requests.filter(item => item.method === method && pattern.test(item.path)).length
  }

  #table(object: string): Map<string, FakeRecord> {
    let table = this.objects.get(object)
    if (!table) this.objects.set(object, (table = new Map()))
    return table
  }

  #id(prefix: string): string {
    return `${prefix}${String(++this.#next).padStart(15, '0')}`
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks).toString('utf8')
    const url = new URL(request.url ?? '/', this.url)
    const method = request.method ?? 'GET'
    const logged = { method, path: `${url.pathname}${url.search}`, body }
    this.requests.push(logged)
    const json = (status: number, value: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(value))
    }
    const csv = (text: string, headers: Record<string, string> = {}): void => {
      response.writeHead(200, { 'content-type': 'text/csv', ...headers })
      response.end(text)
    }
    const fault = this.fault?.(logged) ?? null
    if (fault !== null) return json(fault, [{ errorCode: 'FAULT', message: 'A test fault' }])

    if (url.pathname === '/services/oauth2/token') return this.#token(method, body, request, json)

    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]
    if (!token || !this.tokens.has(token)) {
      return json(401, [{ errorCode: 'INVALID_SESSION_ID', message: 'Session expired or invalid' }])
    }
    const prefix = `/services/data/v${API_VERSION}`
    if (!url.pathname.startsWith(`${prefix}/`)) {
      return json(404, [
        { errorCode: 'NOT_FOUND', message: 'The requested resource does not exist' },
      ])
    }
    const path = url.pathname.slice(prefix.length)
    const notFound = (): void =>
      json(404, [{ errorCode: 'NOT_FOUND', message: 'The requested resource does not exist' }])

    if (method === 'GET' && path === '/limits') return json(200, this.limits)

    const describe = /^\/sobjects\/([^/]+)\/describe$/.exec(path)
    if (method === 'GET' && describe) {
      const records = this.records(describe[1]!)
      const names = [...new Set(records.flatMap(record => Object.keys(record)))]
      return json(200, { name: describe[1], fields: names.map(name => ({ name, type: 'string' })) })
    }

    if (method === 'POST' && path === '/jobs/ingest') {
      const input = JSON.parse(body) as Record<string, string>
      if (input.contentType !== 'CSV' || input.lineEnding !== 'LF') {
        return json(400, [{ errorCode: 'INVALIDJOB', message: 'CSV with LF only' }])
      }
      if (input.operation === 'upsert' && !input.externalIdFieldName) {
        return json(400, [{ errorCode: 'INVALIDJOB', message: 'No external id field' }])
      }
      const job: IngestJob = {
        id: this.#id('750'),
        state: 'Open',
        object: input.object!,
        operation: input.operation!,
        externalIdFieldName: input.externalIdFieldName,
        csv: null,
        polls: 0,
        successes: [],
        failures: [],
        unprocessed: [],
        header: [],
      }
      this.ingestJobs.set(job.id, job)
      return json(200, this.#ingestInfo(job))
    }

    const ingest = /^\/jobs\/ingest\/([^/]+)(?:\/([A-Za-z]+))?$/.exec(path)
    if (ingest) {
      const job = this.ingestJobs.get(ingest[1]!)
      if (!job) return notFound()
      const part = ingest[2]
      if (method === 'PUT' && part === 'batches') {
        if (job.state !== 'Open' || job.csv !== null) {
          return json(400, [{ errorCode: 'INVALIDJOBSTATE', message: 'The job takes one upload' }])
        }
        if (request.headers['content-type'] !== 'text/csv') {
          return json(415, [{ errorCode: 'UNSUPPORTED_MEDIA_TYPE', message: 'text/csv only' }])
        }
        job.csv = body
        response.writeHead(201)
        response.end()
        return
      }
      if (method === 'PATCH' && part === undefined) {
        const { state } = JSON.parse(body) as { state: string }
        if (state === 'Aborted') job.state = 'Aborted'
        else if (state === 'UploadComplete' && job.state === 'Open') {
          job.state = 'UploadComplete'
          job.polls = this.pollsBeforeDone
          this.#process(job)
        } else return json(400, [{ errorCode: 'INVALIDJOBSTATE', message: 'Bad state change' }])
        return json(200, this.#ingestInfo(job))
      }
      if (method === 'GET' && part === undefined) return json(200, this.#ingestInfo(job, true))
      const original = job.header
      if (method === 'GET' && part === 'successfulResults') {
        return csv(
          writeCsv(['sf__Id', 'sf__Created', ...original], job.successes, { nullMarker: '' }),
        )
      }
      if (method === 'GET' && part === 'failedResults') {
        return csv(writeCsv(['sf__Id', 'sf__Error', ...original], job.failures, { nullMarker: '' }))
      }
      if (method === 'GET' && part === 'unprocessedrecords') {
        return csv(writeCsv(original, job.unprocessed, { nullMarker: '' }))
      }
      return notFound()
    }

    if (method === 'POST' && path === '/jobs/query') {
      const input = JSON.parse(body) as { operation: string; query: string }
      if (input.operation !== 'query') {
        return json(400, [{ errorCode: 'INVALIDJOB', message: 'query only' }])
      }
      let result: { header: string[]; rows: (string | null)[][] }
      try {
        result = this.#select(input.query)
      } catch (error) {
        return json(400, [{ errorCode: 'MALFORMED_QUERY', message: String(error) }])
      }
      const job: QueryJob = {
        id: this.#id('751'),
        state: 'UploadComplete',
        query: input.query,
        ...result,
      }
      this.queryJobs.set(job.id, job)
      return json(200, { id: job.id, operation: 'query', object: '', state: job.state })
    }

    const query = /^\/jobs\/query\/([^/]+)(\/results)?$/.exec(path)
    if (method === 'GET' && query) {
      const job = this.queryJobs.get(query[1]!)
      if (!job) return notFound()
      if (!query[2]) {
        if (job.state === 'UploadComplete') job.state = 'InProgress'
        else if (job.state === 'InProgress') job.state = 'JobComplete'
        return json(200, { id: job.id, operation: 'query', state: job.state })
      }
      if (job.state !== 'JobComplete') {
        return json(400, [{ errorCode: 'INVALIDJOBSTATE', message: 'The job is not complete' }])
      }
      const locator = url.searchParams.get('locator')
      const start = locator ? Number.parseInt(locator, 36) : 0
      const size = Number(url.searchParams.get('maxRecords') ?? this.pageSize)
      const rows = job.rows.slice(start, start + size)
      const next = start + size < job.rows.length ? (start + size).toString(36) : 'null'
      return csv(writeCsv(job.header, rows, { nullMarker: '' }), {
        'Sforce-Locator': next,
        'Sforce-NumberOfRecords': String(rows.length),
      })
    }
    return notFound()
  }

  #token(
    method: string,
    body: string,
    request: IncomingMessage,
    json: (status: number, value: unknown) => void,
  ): void {
    const form = new URLSearchParams(body)
    const refuse = (description: string): void =>
      json(400, { error: 'invalid_grant', error_description: description })
    if (method !== 'POST') return refuse('POST only')
    if (request.headers['content-type'] !== 'application/x-www-form-urlencoded') {
      return refuse('form only')
    }
    if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer') {
      return refuse('unsupported grant type')
    }
    const [header = '', claims = '', signature = ''] = (form.get('assertion') ?? '').split('.')
    const decode = (part: string): Record<string, unknown> =>
      JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>
    if (decode(header).alg !== 'RS256') return refuse('RS256 only')
    const valid = createVerify('RSA-SHA256')
      .update(`${header}.${claims}`)
      .verify(TEST_KEYS.publicKey, Buffer.from(signature, 'base64url'))
    if (!valid) return refuse('invalid assertion')
    const claim = decode(claims)
    if (claim.iss !== CLIENT_ID) return refuse('invalid client_id')
    if (claim.sub !== USERNAME) return refuse("user hasn't approved this consumer")
    if (claim.aud !== this.url) return refuse('audience is invalid')
    if (typeof claim.exp !== 'number' || claim.exp * 1000 < Date.now()) return refuse('expired')
    const token = `token-${this.tokens.size + 1}-${this.#id('00D')}`
    this.tokens.add(token)
    json(200, { access_token: token, instance_url: this.url, token_type: 'Bearer' })
  }

  #ingestInfo(job: IngestJob, poll = false): Record<string, unknown> {
    let state = job.state
    if (poll && state === 'UploadComplete') {
      // The work is done at once. The state shows it after some reads.
      if (job.polls > 0) {
        job.polls -= 1
        state = 'InProgress'
      } else {
        job.state = job.errorMessage ? 'Failed' : 'JobComplete'
        state = job.state
      }
    }
    return {
      id: job.id,
      state,
      object: job.object,
      operation: job.operation,
      externalIdFieldName: job.externalIdFieldName,
      contentType: 'CSV',
      lineEnding: 'LF',
      numberRecordsProcessed: job.successes.length + job.failures.length,
      numberRecordsFailed: job.failures.length,
      ...(job.errorMessage && state === 'Failed' ? { errorMessage: job.errorMessage } : {}),
    }
  }

  #process(job: IngestJob): void {
    const [header = [], ...rows] = parseCsv(job.csv ?? '')
    job.header = header
    if (this.failNextIngestJob) {
      this.failNextIngestJob = false
      job.errorMessage = 'InvalidBatch : Field name not found'
      job.unprocessed = rows
      return
    }
    const table = this.#table(job.object)
    rows.forEach((row, index) => {
      if (this.processOnly !== null && index >= this.processOnly) {
        job.unprocessed.push(row)
        return
      }
      const fields: FakeRecord = {}
      header.forEach((name, at) => (fields[name] = row[at] ?? ''))
      if (row.includes('FAIL')) {
        job.failures.push([
          '',
          'FIELD_CUSTOM_VALIDATION_EXCEPTION:The value FAIL is not valid:--',
          ...row,
        ])
        return
      }
      if (job.operation === 'delete') {
        const id = fields.Id ?? ''
        if (!table.delete(id)) {
          job.failures.push([id, 'ENTITY_IS_DELETED:entity is deleted:--', ...row])
        } else job.successes.push([id, 'false', ...row])
        return
      }
      const external = job.externalIdFieldName!
      const found = [...table.values()].find(record => record[external] === fields[external])
      const record: FakeRecord = found ?? { Id: this.#id('001') }
      for (const [name, value] of Object.entries(fields)) {
        // An empty field does not change the record. `#N/A` clears the field.
        if (value === '') continue
        record[name] = value === '#N/A' ? null : value
      }
      record.SystemModstamp = this.clock.toISOString()
      table.set(record.Id!, record)
      job.successes.push([record.Id!, found ? 'false' : 'true', ...row])
    })
  }

  /** A small part of SOQL: a field list, one object, and conditions with AND. */
  #select(soql: string): { header: string[]; rows: (string | null)[][] } {
    const match = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+))?$/s.exec(soql.trim())
    if (!match) throw new Error(`unexpected token in ${soql}`)
    const header = match[1]!.split(',').map(field => field.trim())
    const tests = (match[3] ?? '')
      .split(/ AND /)
      .map(part => part.trim().replace(/^\((.*)\)$/s, '$1'))
      .filter(part => part !== '')
      .map(part => this.#condition(part))
    const rows = this.records(match[2]!)
      .filter(record => tests.every(test => test(record)))
      .map(record => header.map(field => record[field] ?? null))
    return { header, rows }
  }

  #condition(text: string): (record: FakeRecord) => boolean {
    const literal = (value: string): string =>
      value.slice(1, -1).replace(/\\(.)/g, (_, char: string) => (char === 'n' ? '\n' : char))
    let match = /^(\w+) != null$/.exec(text)
    if (match) {
      const field = match[1]!
      return record => (record[field] ?? '') !== ''
    }
    match = /^(\w+) >= (\d{4}-\d{2}-\d{2}T[\d:.]+Z)$/.exec(text)
    if (match) {
      const [, field, time] = match
      return record => Date.parse(record[field!] ?? '') >= Date.parse(time!)
    }
    match = /^(\w+) = ('(?:[^'\\]|\\.)*')$/.exec(text)
    if (match) {
      const [, field, value] = match
      return record => record[field!] === literal(value!)
    }
    match = /^(\w+) IN \((.*)\)$/s.exec(text)
    if (match) {
      const field = match[1]!
      const values = (match[2]!.match(/'(?:[^'\\]|\\.)*'/g) ?? []).map(literal)
      return record => values.includes(record[field] ?? '')
    }
    throw new Error(`unexpected condition ${text}`)
  }
}
