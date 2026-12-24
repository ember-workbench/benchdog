import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { enqueue, parseCsv, relay } from '../src/index.js'
import type { RelayOptions, SalesforceClient } from '../src/index.js'
import type { FakeSalesforce } from './fake-salesforce.js'
import { ENGINES, FAST, openDb, openOrg } from './support.js'
import type { TestDb } from './support.js'

describe.each(ENGINES)('destination on $engine', ({ engine, skip }) => {
  let db: TestDb
  let org: FakeSalesforce
  let client: SalesforceClient
  let options: RelayOptions

  beforeEach(async context => {
    if (skip) return context.skip()
    db = await openDb(engine, 'destination')
    ;({ org, client } = await openOrg())
    options = {
      client,
      executor: db.executor,
      object: 'Account',
      table: 'customers',
      keyColumn: 'id',
      externalIdField: 'App_Key__c',
      mapping: { name: 'Name', region: 'Region__c', score: 'Score__c' },
      ...FAST,
    }
  })
  afterEach(async () => {
    await org?.stop()
    await db?.close()
  })

  /** Writes an app row and its outbox row in one transaction, as an app does. */
  const save = (id: number, name: string, region: string | null = 'west', score = 1) =>
    db.executor.transaction(async tx => {
      const mark = (n: number): string => (engine === 'postgres' ? `$${n}` : '?')
      const updated = await tx.query(
        `UPDATE customers SET name = ${mark(1)}, region = ${mark(2)}, score = ${mark(3)} WHERE id = ${mark(4)}`,
        [name, region, score, id],
      )
      if (updated.affected === 0) {
        await tx.query(
          `INSERT INTO customers (id, name, region, score) VALUES (${mark(1)}, ${mark(2)}, ${mark(3)}, ${mark(4)})`,
          [id, name, region, score],
        )
      }
      await enqueue(tx, { object: 'Account', key: id, op: 'upsert' })
    })
  const outbox = () =>
    db.sql('SELECT "key", op, job_id, done_at, error, attempts FROM bdm_sf_outbox ORDER BY id')
  const accounts = () =>
    org.records('Account').map(record => [record.App_Key__c, record.Name, record.Region__c])
  const uploads = () => org.count('PUT', /\/batches$/)

  it('does not write the outbox row when the transaction of the app rolls back', async () => {
    await expect(
      db.executor.transaction(async tx => {
        await enqueue(tx, { object: 'Account', key: 1, op: 'upsert' })
        throw new Error('the app failed')
      }),
    ).rejects.toThrow('the app failed')
    expect(await outbox()).toEqual([])
  })

  it('sends the rows with a Bulk upsert on the External ID field', async () => {
    await save(1, 'One')
    await save(2, 'Two, with a comma', null, 7)
    const result = await relay(options)
    expect(result).toMatchObject({ done: 2, failed: 0, unprocessed: 0, paused: false })
    expect(result.jobs).toEqual([
      { id: result.jobs[0]!.id, operation: 'upsert', state: 'JobComplete', resumed: false },
    ])
    expect(accounts()).toEqual([
      ['1', 'One', 'west'],
      ['2', 'Two, with a comma', null],
    ])
    const upload = org.requests.find(item => item.method === 'PUT')!
    expect(parseCsv(upload.body)).toEqual([
      ['App_Key__c', 'Name', 'Region__c', 'Score__c'],
      ['1', 'One', 'west', '1'],
      ['2', 'Two, with a comma', '#N/A', '7'],
    ])
    const rows = await outbox()
    expect(rows.every(row => row.done_at !== null && row.error === null)).toBe(true)
  })

  it('makes one record when the relay runs two times', async () => {
    await save(1, 'One')
    await relay(options)
    const second = await relay(options)
    expect(second).toMatchObject({ done: 0, jobs: [] })
    expect(uploads()).toBe(1)

    // The same key again: the upsert changes the record and does not add one.
    await save(1, 'One again')
    await save(1, 'One, the last')
    const third = await relay(options)
    expect(third.done).toBe(2)
    expect(accounts()).toEqual([['1', 'One, the last', 'west']])
    expect(parseCsv(org.requests.filter(item => item.method === 'PUT').at(-1)!.body)).toHaveLength(
      2,
    )
  })

  it('leaves a field as it is with nulls: skip', async () => {
    await save(1, 'One', 'west')
    await relay(options)
    await save(1, 'One', null)
    await relay({ ...options, nulls: 'skip' })
    expect(accounts()).toEqual([['1', 'One', 'west']])
    await save(1, 'One', null)
    await relay(options)
    expect(accounts()).toEqual([['1', 'One', null]])
  })

  it('records the error of a failed record and sends it again after a fix', async () => {
    await save(1, 'One')
    await save(2, 'FAIL')
    await save(3, 'Three')
    const first = await relay(options)
    expect(first).toMatchObject({ done: 2, failed: 1, unprocessed: 0 })
    const rows = await outbox()
    expect(rows[1]).toMatchObject({ key: '2', job_id: null, done_at: null, attempts: 1 })
    expect(rows[1]!.error).toMatch(/^FIELD_CUSTOM_VALIDATION_EXCEPTION:/)
    expect(accounts().map(row => row[0])).toEqual(['1', '3'])

    // The row is still bad: one more attempt, one more error. The other rows do not go again.
    const second = await relay(options)
    expect(second).toMatchObject({ done: 0, failed: 1 })
    expect(parseCsv(org.requests.filter(item => item.method === 'PUT').at(-1)!.body)).toHaveLength(
      2,
    )
    expect((await outbox())[1]).toMatchObject({ attempts: 2 })

    await db.sql("UPDATE customers SET name = 'Two' WHERE id = 2")
    const third = await relay(options)
    expect(third).toMatchObject({ done: 1, failed: 0 })
    expect((await outbox())[1]).toMatchObject({ error: null, attempts: 2 })
    expect(accounts().map(row => row[1])).toEqual(['One', 'Three', 'Two'])
  })

  it('stops the attempts of a row at maxAttempts', async () => {
    await save(1, 'FAIL')
    await relay({ ...options, maxAttempts: 2 })
    await relay({ ...options, maxAttempts: 2 })
    const third = await relay({ ...options, maxAttempts: 2 })
    expect(third.jobs).toEqual([])
    expect(uploads()).toBe(2)
    expect((await outbox())[0]).toMatchObject({ attempts: 2, done_at: null })
  })

  it('leaves the records that the org did not process for the next call', async () => {
    for (const id of [1, 2, 3, 4]) await save(id, `Name ${id}`)
    org.processOnly = 2
    const first = await relay(options)
    expect(first).toMatchObject({ done: 2, failed: 0, unprocessed: 2 })
    expect((await outbox()).map(row => [row.done_at !== null, row.attempts, row.job_id])).toEqual([
      [true, 0, first.jobs[0]!.id],
      [true, 0, first.jobs[0]!.id],
      [false, 0, null],
      [false, 0, null],
    ])
    org.processOnly = null
    const second = await relay(options)
    expect(second).toMatchObject({ done: 2, unprocessed: 0 })
    expect(accounts()).toHaveLength(4)
  })

  it('records the message of a job that failed as a whole', async () => {
    await save(1, 'One')
    org.failNextIngestJob = true
    const first = await relay(options)
    expect(first).toMatchObject({ done: 0, failed: 1 })
    expect(first.jobs[0]!.state).toBe('Failed')
    expect((await outbox())[0]).toMatchObject({ attempts: 1, done_at: null })
    expect((await outbox())[0]!.error).toMatch(/^JOB_FAILED:InvalidBatch/)
    expect(await relay(options)).toMatchObject({ done: 1 })
  })

  it('resumes from the job after a crash between the upload and the marks', async () => {
    await save(1, 'One')
    await save(2, 'FAIL')
    // The org takes the upload and starts the job. The read of the job state then fails.
    org.fault = request =>
      request.method === 'GET' && /\/jobs\/ingest\/\w+$/.test(request.path) ? 500 : null
    await expect(relay(options)).rejects.toThrow(/HTTP 500/)
    const pending = await outbox()
    expect(pending.every(row => row.job_id !== null && row.done_at === null)).toBe(true)
    expect(accounts()).toEqual([['1', 'One', 'west']])

    org.fault = null
    const result = await relay(options)
    expect(result.jobs[0]).toEqual({
      id: pending[0]!.job_id,
      operation: 'upsert',
      state: 'JobComplete',
      resumed: true,
    })
    // The first job has the results. The relay uploads only the failed row again.
    expect(result).toMatchObject({ done: 1, failed: 2 })
    expect(uploads()).toBe(2)
    expect(parseCsv(org.requests.filter(item => item.method === 'PUT').at(-1)!.body)).toEqual([
      ['App_Key__c', 'Name', 'Region__c', 'Score__c'],
      ['2', 'FAIL', 'west', '1'],
    ])
    expect(accounts()).toHaveLength(1)
    expect((await outbox())[0]).toMatchObject({ error: null, attempts: 0 })
  })

  it('aborts an open job after a crash before the end of the upload', async () => {
    await save(1, 'One')
    org.fault = request => (request.method === 'PUT' ? 500 : null)
    await expect(relay(options)).rejects.toThrow(/HTTP 500/)
    const jobId = (await outbox())[0]!.job_id as string
    expect(jobId).not.toBeNull()

    org.fault = null
    const result = await relay(options)
    expect(result.jobs[0]).toMatchObject({ id: jobId, state: 'Aborted', resumed: true })
    expect(org.ingestJobs.get(jobId)!.state).toBe('Aborted')
    expect(result.jobs[1]).toMatchObject({ operation: 'upsert', state: 'JobComplete' })
    expect(result.done).toBe(1)
    expect(accounts()).toEqual([['1', 'One', 'west']])
  })

  it('sorts the upload by the parent field', async () => {
    await save(1, 'One', 'west')
    await save(2, 'Two', 'east')
    await save(3, 'Three', 'west')
    await save(4, 'Four', 'east')
    await relay({ ...options, parentField: 'Region__c' })
    const upload = parseCsv(org.requests.find(item => item.method === 'PUT')!.body)
    expect(upload.slice(1).map(row => [row[0], row[2]])).toEqual([
      ['2', 'east'],
      ['4', 'east'],
      ['1', 'west'],
      ['3', 'west'],
    ])
  })

  it('takes maxRecordsPerJob rows in the order of the outbox', async () => {
    for (const id of [1, 2, 3]) await save(id, `Name ${id}`)
    expect(await relay({ ...options, maxRecordsPerJob: 2 })).toMatchObject({ done: 2 })
    expect(accounts().map(row => row[0])).toEqual(['1', '2'])
    expect(await relay({ ...options, maxRecordsPerJob: 2 })).toMatchObject({ done: 1 })
  })

  it('makes the upload smaller than maxUploadBytes', async () => {
    for (const id of [1, 2, 3, 4]) await save(id, `Name ${id}`)
    const result = await relay({ ...options, maxUploadBytes: 90 })
    expect(result.done).toBe(2)
    expect(Buffer.byteLength(org.requests.find(item => item.method === 'PUT')!.body)).toBeLessThan(
      90,
    )
    await expect(relay({ ...options, maxUploadBytes: 10 })).rejects.toThrow(/maxUploadBytes/)
  })

  it('deletes by the Salesforce Id that it finds by the External ID', async () => {
    await save(1, 'One')
    await save(2, 'Two')
    await relay(options)
    await db.executor.transaction(async tx => {
      await tx.query('DELETE FROM customers WHERE id = 1')
      await enqueue(tx, { object: 'Account', key: 1, op: 'delete' })
      // The org has no record with this key: the delete is done at once.
      await enqueue(tx, { object: 'Account', key: 99, op: 'delete' })
    })
    const result = await relay(options)
    expect(result).toMatchObject({ done: 2, failed: 0 })
    expect(result.jobs).toMatchObject([{ operation: 'delete', state: 'JobComplete' }])
    expect(accounts()).toEqual([['2', 'Two', 'west']])
    const job = [...org.ingestJobs.values()].at(-1)!
    expect(job.header).toEqual(['Id'])
    expect((await relay(options)).jobs).toEqual([])
  })

  it('sends the last op of a key: a delete after an upsert is a delete', async () => {
    await save(1, 'One')
    await relay(options)
    await save(1, 'One again')
    await db.executor.transaction(async tx => {
      await tx.query('DELETE FROM customers WHERE id = 1')
      await enqueue(tx, { object: 'Account', key: 1, op: 'delete' })
    })
    const result = await relay(options)
    expect(result.done).toBe(2)
    expect(result.jobs.map(job => job.operation)).toEqual(['delete'])
    expect(accounts()).toEqual([])
  })

  it('marks an upsert with no SQL row as done and sends nothing', async () => {
    await enqueue(db.executor, { object: 'Account', key: 5, op: 'upsert' })
    const result = await relay(options)
    expect(result).toMatchObject({ skipped: 1, jobs: [] })
    expect((await outbox())[0]!.done_at).not.toBeNull()
  })

  it('resumes a delete job after a crash', async () => {
    await save(1, 'One')
    await save(2, 'Two')
    await relay(options)
    await enqueue(db.executor, { object: 'Account', key: 1, op: 'delete' })
    await enqueue(db.executor, { object: 'Account', key: 2, op: 'delete' })
    org.processOnly = 1
    const before = uploads()
    org.fault = request =>
      request.method === 'GET' && /\/jobs\/ingest\/\w+$/.test(request.path) ? 500 : null
    await expect(relay(options)).rejects.toThrow(/HTTP 500/)
    org.fault = null
    org.processOnly = null
    const result = await relay(options)
    // The first job deleted key 1. The relay sends key 2 in a second job.
    expect(result.jobs.map(job => [job.operation, job.resumed])).toEqual([
      ['delete', true],
      ['delete', false],
    ])
    expect(result).toMatchObject({ done: 2, unprocessed: 1 })
    expect(uploads()).toBe(before + 2)
    expect(accounts()).toEqual([])
  })

  it('takes only the rows of its object', async () => {
    await save(1, 'One')
    await enqueue(db.executor, { object: 'Contact', key: 1, op: 'upsert' })
    await relay(options)
    expect((await outbox()).map(row => row.done_at !== null)).toEqual([true, false])
  })

  it('does no work when an allocation is below the floor', async () => {
    await save(1, 'One')
    org.limits = { DailyApiRequests: { Max: 1000, Remaining: 100 } }
    const throttle = { limit: ['DailyApiRequests'], floor: 0.2 }
    const paused = await relay({ ...options, throttle })
    expect(paused).toMatchObject({ paused: true, done: 0, jobs: [] })
    expect(paused.pauseReason).toBe('DailyApiRequests has 100 of 1000 left, below the floor 0.2.')
    expect(uploads()).toBe(0)
    org.limits = { DailyApiRequests: { Max: 1000, Remaining: 200 } }
    expect(await relay({ ...options, throttle })).toMatchObject({ paused: false, done: 1 })
  })

  it('records a job that the org no longer has, and sends the rows again', async () => {
    await save(1, 'One')
    org.fault = request =>
      request.method === 'GET' && /\/jobs\/ingest\/\w+$/.test(request.path) ? 500 : null
    await expect(relay(options)).rejects.toThrow(/HTTP 500/)
    const jobId = (await outbox())[0]!.job_id as string
    org.fault = null
    org.ingestJobs.delete(jobId)

    const result = await relay(options)
    expect(result.jobs[0]).toEqual({
      id: jobId,
      operation: 'unknown',
      state: 'Missing',
      resumed: true,
    })
    expect(result.jobs[1]).toMatchObject({ operation: 'upsert', state: 'JobComplete' })
    expect(result).toMatchObject({ done: 1, unprocessed: 1 })
    expect((await db.sql('SELECT state FROM bdm_sf_jobs ORDER BY created_at, job_id')).length).toBe(
      2,
    )
  })

  it('sends nothing when another relay took a row', async () => {
    await save(1, 'One')
    let taken = false
    org.fault = request => {
      if (request.method === 'POST' && /\/jobs\/ingest$/.test(request.path) && !taken) {
        taken = true
        void db.sql("UPDATE bdm_sf_outbox SET job_id = 'other'")
      }
      return null
    }
    const result = await relay(options)
    expect(result.jobs).toEqual([])
    expect(uploads()).toBe(0)
    expect(org.ingestJobs.size).toBe(1)
    expect([...org.ingestJobs.values()][0]!.state).toBe('Aborted')
    expect((await outbox())[0]).toMatchObject({ job_id: 'other', done_at: null })
  })

  it('reads the clock for done_at of the rows before it reads it for finished_at of the job', async () => {
    await save(1, 'One')
    let tick = Date.UTC(2026, 0, 1)
    const now = (): Date => new Date((tick += 1000))
    await relay({ ...options, now })
    const [row] = await db.sql('SELECT done_at FROM bdm_sf_outbox')
    const [job] = await db.sql('SELECT finished_at FROM bdm_sf_jobs')
    expect(String(job!.finished_at) > String(row!.done_at)).toBe(true)
  })

  it('reads the results of a job that is Open after the wait', async () => {
    await save(1, 'One')
    // The client gives a job that has not ended, and then an Open job. The package client never
    // gives an Open job from a wait, so this is a client that the host built.
    const wrapped = new Proxy(client, {
      get(target, name) {
        if (name === 'getIngestJob') {
          return async (id: string) => ({
            ...(await target.getIngestJob(id)),
            state: 'UploadComplete',
          })
        }
        if (name === 'waitForIngestJob') {
          return async (id: string, wait: object) => ({
            ...(await target.waitForIngestJob(id, wait)),
            state: 'Open',
          })
        }
        const value = Reflect.get(target, name, target) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const result = await relay({ ...options, client: wrapped })
    expect(result).toMatchObject({ done: 1, failed: 0, unprocessed: 0 })
    expect(result.jobs.map(job => job.state)).toEqual(['Open'])
    expect((await outbox())[0]).toMatchObject({ done_at: expect.any(String) })
  })

  it('refuses a mapping that is empty or that uses a field two times', async () => {
    await expect(relay({ ...options, mapping: {} })).rejects.toThrow(
      'The mapping of the relay is empty.',
    )
    await expect(relay({ ...options, mapping: { name: 'Name', other: 'name' } })).rejects.toThrow(
      'The mapping of the relay uses a field two times.',
    )
    await expect(relay({ ...options, parentField: 'Missing__c' })).rejects.toThrow(
      'The parentField of the relay is not in the mapping.',
    )
  })
})
