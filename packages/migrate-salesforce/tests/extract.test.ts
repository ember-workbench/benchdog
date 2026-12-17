import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { extract, readCheckpoint } from '../src/index.js'
import type { ExtractOptions, SalesforceClient } from '../src/index.js'
import type { FakeSalesforce } from './fake-salesforce.js'
import { ENGINES, FAST, openDb, openOrg } from './support.js'
import type { TestDb } from './support.js'

describe.each(ENGINES)('extract on $engine', ({ engine, skip }) => {
  let db: TestDb
  let org: FakeSalesforce
  let client: SalesforceClient
  let options: ExtractOptions

  beforeEach(async context => {
    if (skip) return context.skip()
    db = await openDb(engine, 'extract')
    ;({ org, client } = await openOrg())
    options = {
      client,
      executor: db.executor,
      object: 'Account',
      table: 'sf_accounts',
      idColumn: 'sf_id',
      mapping: { Name: 'name', Industry: 'industry' },
      ...FAST,
    }
    for (const name of ['A', 'B', 'C', 'D', 'E']) {
      org.insert('Account', { Name: name, Industry: name === 'C' ? null : 'Tech', Secret__c: 's' })
    }
  })
  afterEach(async () => {
    await org?.stop()
    await db?.close()
  })

  const names = async (): Promise<unknown[]> =>
    (await db.sql('SELECT name FROM sf_accounts ORDER BY name')).map(row => row.name)

  it('copies the mapped fields, page by page', async () => {
    const result = await extract(options)
    expect(result).toMatchObject({ rows: 5, totalRows: 5, pages: 3, done: true, paused: false })
    expect(result.highWater).toBe('2026-12-01T00:00:00.000Z')
    const rows = await db.sql('SELECT sf_id, name, industry FROM sf_accounts ORDER BY name')
    expect(rows).toHaveLength(5)
    expect(rows[2]).toEqual({ sf_id: org.records('Account')[2]!.Id, name: 'C', industry: null })
    const query = JSON.parse(org.requests.find(item => item.path.endsWith('/jobs/query'))!.body)
    expect(query.query).toBe('SELECT Id, Name, Industry, SystemModstamp FROM Account')
    expect(await readCheckpoint(db.executor, 'Account:sf_accounts')).toMatchObject({
      jobId: null,
      locator: null,
      rowsDone: 5,
      highWater: '2026-12-01T00:00:00.000Z',
    })
  })

  it('writes the same rows one time when it runs two times', async () => {
    await extract(options)
    org.update('Account', org.records('Account')[0]!.Id!, { Name: 'A2' })
    await extract(options)
    expect(await names()).toEqual(['A2', 'B', 'C', 'D', 'E'])
  })

  it('adds the where condition and a page size', async () => {
    const result = await extract({ ...options, where: "Name IN ('A', 'B', 'E')", pageSize: 10 })
    expect(result).toMatchObject({ rows: 3, pages: 1 })
    expect(await names()).toEqual(['A', 'B', 'E'])
    expect(org.requests.at(-1)!.path).toMatch(/results\?maxRecords=10$/)
  })

  it('resumes from the checkpoint after a crash in the paging', async () => {
    // The third page of results fails: the run stops after two pages.
    let pages = 0
    org.fault = request =>
      request.method === 'GET' && /\/results/.test(request.path) && ++pages === 3 ? 500 : null
    await expect(extract(options)).rejects.toThrow(/HTTP 500/)
    expect(await names()).toEqual(['A', 'B', 'C', 'D'])
    const checkpoint = await readCheckpoint(db.executor, 'Account:sf_accounts')
    expect(checkpoint).toMatchObject({ rowsDone: 4, highWater: null })
    expect(checkpoint!.jobId).not.toBeNull()
    expect(checkpoint!.locator).not.toBeNull()

    org.fault = null
    const before = org.requests.length
    const result = await extract(options)
    expect(result).toMatchObject({
      resumed: true,
      jobId: checkpoint!.jobId,
      rows: 1,
      totalRows: 5,
      pages: 1,
      done: true,
    })
    expect(await names()).toEqual(['A', 'B', 'C', 'D', 'E'])
    const later = org.requests.slice(before)
    expect(later.some(item => item.method === 'POST' && item.path.endsWith('/jobs/query'))).toBe(
      false,
    )
    expect(later.at(-1)!.path).toContain(`locator=${checkpoint!.locator}`)
  })

  it('does not write half a page', async () => {
    await db.executor.query(
      engine === 'sqlite'
        ? `CREATE TRIGGER no_d BEFORE INSERT ON sf_accounts WHEN NEW.name = 'D'
           BEGIN SELECT RAISE(ABORT, 'no D'); END`
        : `ALTER TABLE sf_accounts ADD CONSTRAINT no_d CHECK (name <> 'D')`,
    )
    await expect(extract(options)).rejects.toThrow()
    // The page with C and D rolled back, and the checkpoint is at the end of the first page.
    expect(await names()).toEqual(['A', 'B'])
    expect(await readCheckpoint(db.executor, 'Account:sf_accounts')).toMatchObject({ rowsDone: 2 })
  })

  it('starts a new job when the org does not have the job of the checkpoint', async () => {
    let pages = 0
    org.fault = request =>
      request.method === 'GET' && /\/results/.test(request.path) && ++pages === 2 ? 500 : null
    await expect(extract(options)).rejects.toThrow()
    org.fault = null
    org.queryJobs.clear()
    const result = await extract(options)
    expect(result).toMatchObject({ resumed: false, rows: 5, totalRows: 5, done: true })
    expect(await names()).toEqual(['A', 'B', 'C', 'D', 'E'])
  })

  it('gets only the changed records in an incremental run', async () => {
    await extract({ ...options, incremental: true })
    org.clock = new Date('2026-12-02T08:30:00.000Z')
    org.update('Account', org.records('Account')[1]!.Id!, { Name: 'B2' })
    org.insert('Account', { Name: 'F', Industry: 'Retail' })

    const result = await extract({ ...options, incremental: true })
    const query = JSON.parse(
      org.requests.filter(item => item.path.endsWith('/jobs/query')).at(-1)!.body,
    )
    expect(query.query).toBe(
      'SELECT Id, Name, Industry, SystemModstamp FROM Account WHERE SystemModstamp >= 2026-12-01T00:00:00.000Z',
    )
    // The mark is inclusive, so the five records of the first run come again.
    expect(result).toMatchObject({ done: true, highWater: '2026-12-02T08:30:00.000Z' })
    expect(await names()).toEqual(['A', 'B2', 'C', 'D', 'E', 'F'])

    org.clock = new Date('2026-12-03T00:00:00.000Z')
    org.insert('Account', { Name: 'G', Industry: 'Retail' })
    const third = await extract({ ...options, incremental: true, where: "Industry = 'Retail'" })
    expect(third.rows).toBe(2)
    const last = JSON.parse(
      org.requests.filter(item => item.path.endsWith('/jobs/query')).at(-1)!.body,
    )
    expect(last.query).toContain(
      "WHERE (Industry = 'Retail') AND SystemModstamp >= 2026-12-02T08:30:00.000Z",
    )
    const overlap = await extract({ ...options, incremental: true, overlapSeconds: 3600 })
    expect(overlap.rows).toBe(1)
    expect(
      JSON.parse(org.requests.filter(item => item.path.endsWith('/jobs/query')).at(-1)!.body).query,
    ).toContain('SystemModstamp >= 2026-12-02T23:00:00.000Z')
  })

  it('pauses between two pages when an allocation is below the floor, and resumes', async () => {
    const throttle = { limit: 'DailyApiRequests', floor: 0.5 }
    let reads = 0
    const limits = org.limits
    org.fault = request => {
      // The second read of the limits is after the first page.
      if (request.path.endsWith('/limits') && ++reads === 2) {
        org.limits = { ...limits, DailyApiRequests: { Max: 1000, Remaining: 100 } }
      }
      return null
    }
    const first = await extract({ ...options, throttle })
    expect(first).toMatchObject({ paused: true, done: false, rows: 2, pages: 1 })
    expect(first.pauseReason).toContain('DailyApiRequests')

    const still = await extract({ ...options, throttle })
    expect(still).toMatchObject({ paused: true, rows: 0, pages: 0 })

    org.limits = limits
    const last = await extract({ ...options, throttle })
    expect(last).toMatchObject({ paused: false, resumed: true, done: true, rows: 3, totalRows: 5 })
    expect(await names()).toEqual(['A', 'B', 'C', 'D', 'E'])
  })

  it('changes a value with the convert option', async () => {
    await extract({ ...options, convert: { Name: text => text.toLowerCase() } })
    expect(await names()).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('refuses a where condition that is empty and a name that is too long', async () => {
    await expect(extract({ ...options, where: '  ' })).rejects.toThrow(
      'The where option of the extract is empty.',
    )
    await expect(extract({ ...options, name: 'x'.repeat(256) })).rejects.toThrow(
      'The name of the checkpoint is too long.',
    )
    await expect(extract({ ...options, pageSize: 0 })).rejects.toThrow(/pageSize/)
  })

  it('clears the job of the checkpoint when the job does not complete', async () => {
    org.fault = request => {
      if (request.method === 'GET' && /\/jobs\/query\/\w+$/.test(request.path)) {
        for (const job of org.queryJobs.values()) job.state = 'Failed'
      }
      return null
    }
    await expect(extract(options)).rejects.toThrow(/ended in the state Failed/)
    expect(await readCheckpoint(db.executor, 'Account:sf_accounts')).toMatchObject({
      jobId: null,
      locator: null,
    })
  })

  it('refuses a page that does not have a mapped field', async () => {
    org.fault = request => {
      if (request.method === 'GET' && /\/jobs\/query\/\w+$/.test(request.path)) {
        for (const job of org.queryJobs.values()) {
          job.header = ['Id', 'Name']
          job.rows = job.rows.map(row => row.slice(0, 2))
        }
      }
      return null
    }
    await expect(extract(options)).rejects.toThrow(/do not have the field Industry/)
  })
})
