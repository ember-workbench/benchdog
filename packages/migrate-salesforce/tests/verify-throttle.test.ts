import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  OptionError,
  enqueue,
  relay,
  sameValue,
  signals,
  throttleState,
  verify,
} from '../src/index.js'
import type { RelayOptions, SalesforceClient } from '../src/index.js'
import type { FakeSalesforce } from './fake-salesforce.js'
import { ENGINES, FAST, openDb, openOrg } from './support.js'
import type { TestDb } from './support.js'

describe.each(ENGINES)('verify and throttle on $engine', ({ engine, skip }) => {
  let db: TestDb
  let org: FakeSalesforce
  let client: SalesforceClient
  let options: RelayOptions

  beforeEach(async context => {
    if (skip) return context.skip()
    db = await openDb(engine, 'verify')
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
    await db.sql(
      `INSERT INTO customers (id, name, region, score) VALUES
       (1, 'One', 'west', 10), (2, 'Two', NULL, 20), (3, 'Three', 'east', 30)`,
    )
    for (const key of [1, 2, 3])
      await enqueue(db.executor, { object: 'Account', key, op: 'upsert' })
    await relay(options)
  })
  afterEach(async () => {
    await org?.stop()
    await db?.close()
  })

  it('refuses a mapping that is empty', async () => {
    await expect(verify({ ...options, mapping: {} })).rejects.toThrow(
      'The mapping of the check is empty.',
    )
  })

  it('refuses a throttle with no limit name or with a floor that is not valid', async () => {
    await expect(throttleState(client, { limit: [], floor: 0.5 })).rejects.toThrow(
      'The throttle needs one limit name at least.',
    )
    await expect(throttleState(client, { limit: 'DailyApiRequests', floor: 2 })).rejects.toThrow(
      'The throttle floor must be a number from 0 to 1.',
    )
  })

  it('finds no mismatch after a relay', async () => {
    expect(await verify(options)).toEqual({
      compared: 3,
      matched: 3,
      mismatched: 0,
      missingInSalesforce: 0,
      missingInSql: 0,
      sample: [],
    })
  })

  it('finds a field that is not the same, and the rows that one side does not have', async () => {
    const records = org.records('Account')
    org.update('Account', records[0]!.Id!, { Name: 'Changed in the org', Score__c: '10.0' })
    org.insert('Account', { App_Key__c: '77', Name: 'Only in the org' })
    org.insert('Account', { App_Key__c: null, Name: 'No app key' })
    await db.sql(
      "INSERT INTO customers (id, name, region, score) VALUES (4, 'Only in SQL', NULL, 0)",
    )
    const result = await verify(options)
    expect(result).toMatchObject({
      compared: 3,
      matched: 2,
      mismatched: 1,
      missingInSalesforce: 1,
      missingInSql: 1,
    })
    expect(result.sample).toEqual([
      {
        key: '1',
        kind: 'value',
        column: 'name',
        field: 'Name',
        sql: 'One',
        salesforce: 'Changed in the org',
      },
      {
        key: '4',
        kind: 'missing_in_salesforce',
        column: null,
        field: null,
        sql: null,
        salesforce: null,
      },
      { key: '77', kind: 'missing_in_sql', column: null, field: null, sql: null, salesforce: '77' },
    ])
  })

  it('compares a set of keys only, in pages', async () => {
    org.update('Account', org.records('Account')[0]!.Id!, { Name: 'Changed' })
    const good = await verify({ ...options, keys: [2, 3], lookupChunk: 1 })
    expect(good).toMatchObject({ compared: 2, matched: 2, mismatched: 0, missingInSql: 0 })
    const bad = await verify({ ...options, keys: ['1', '2', '404'], sampleSize: 1 })
    expect(bad).toMatchObject({ compared: 2, mismatched: 1, missingInSalesforce: 0 })
    expect(bad.sample).toHaveLength(1)
    const all = await verify({ ...options, sqlPageSize: 2 })
    expect(all).toMatchObject({ compared: 3, mismatched: 1 })
  })

  it('takes a compare function for a column', async () => {
    org.update('Account', org.records('Account')[0]!.Id!, { Name: 'ONE' })
    const compare = {
      name: (sql: unknown, text: string) => String(sql).toUpperCase() === text.toUpperCase(),
    }
    expect(await verify({ ...options, compare })).toMatchObject({ matched: 3, mismatched: 0 })
  })

  it('gives the allocations of the org and the error mix of the jobs', async () => {
    await db.sql("UPDATE customers SET name = 'FAIL' WHERE id IN (1, 2)")
    for (const key of [1, 2, 3])
      await enqueue(db.executor, { object: 'Account', key, op: 'upsert' })
    await relay(options)
    const result = await signals(client, { executor: db.executor })
    // The names are the names of the org. An entry that is not an allocation is not there.
    expect(result.allocations).toEqual({
      DailyApiRequests: { max: 1000, remaining: 900, share: 0.9 },
      DailyBulkV2QueryJobs: { max: 100, remaining: 100, share: 1 },
    })
    expect(result.errorMix).toEqual({
      jobs: 2,
      processed: 6,
      failed: 2,
      failedShare: 2 / 6,
      codes: { FIELD_CUSTOM_VALIDATION_EXCEPTION: 2 },
    })
    expect(
      (await signals(client, { executor: db.executor, recentJobs: 1 })).errorMix,
    ).toMatchObject({
      jobs: 1,
      processed: 3,
      failed: 2,
    })
    expect((await signals(client)).errorMix).toBeNull()
  })

  it('reads the floor of each watched allocation', async () => {
    expect(await throttleState(client, undefined)).toEqual({ paused: false, reason: null })
    const limit = ['DailyApiRequests', 'DailyBulkV2QueryJobs']
    expect(await throttleState(client, { limit, floor: 0.9 })).toEqual({
      paused: false,
      reason: null,
    })
    expect((await throttleState(client, { limit, floor: 0.95 })).paused).toBe(true)
    org.limits = { ...org.limits, Empty: { Max: 0, Remaining: 0 } }
    expect((await throttleState(client, { limit: 'Empty', floor: 1 })).paused).toBe(false)
    await expect(throttleState(client, { limit: 'NoSuchLimit', floor: 0.5 })).rejects.toThrow(
      OptionError,
    )
    await expect(throttleState(client, { limit: 'DailyApiRequests', floor: 20 })).rejects.toThrow(
      OptionError,
    )
  })
})

describe('sameValue', () => {
  it('compares a SQL value with the text of a field', () => {
    const same: [unknown, string][] = [
      [null, ''],
      ['', ''],
      ['text', 'text'],
      [10, '10.0'],
      [1.5, '1.50'],
      [10n, '10'],
      [true, 'true'],
      [0, 'false'],
      [1, 'true'],
      [new Date('2026-12-01T10:00:00Z'), '2026-12-01T10:00:00.000+0000'],
    ]
    for (const [sql, text] of same)
      expect(sameValue(sql, text), `${String(sql)} ${text}`).toBe(true)
    const different: [unknown, string][] = [
      [null, 'x'],
      ['a', 'A'],
      [10, '11'],
      [10, 'ten'],
      [true, 'false'],
      ['10', '10.0'],
      [new Date('2026-12-01T10:00:00Z'), '2026-12-01T10:00:01.000Z'],
    ]
    for (const [sql, text] of different)
      expect(sameValue(sql, text), `${String(sql)} ${text}`).toBe(false)
  })
})
