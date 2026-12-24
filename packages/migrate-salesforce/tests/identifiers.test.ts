import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  OptionError,
  SalesforceClient,
  enqueue,
  extract,
  quoteName,
  quoteTable,
  relay,
  salesforceName,
  soqlDateTime,
  soqlString,
  sqlName,
  verify,
} from '../src/index.js'
import type { FakeSalesforce } from './fake-salesforce.js'
import { FAST, openDb, openOrg } from './support.js'
import type { TestDb } from './support.js'

const BAD_SQL = ['name; DROP TABLE users', 'a"b', 'a b', '', '1abc', 'a-b', 'a`b', "a'b", 'a.b.c.d']
const BAD_SF = [
  'Name, Secret__c',
  "Name FROM User WHERE x = ''",
  'a b',
  '',
  '1a',
  'a-b',
  'A.B',
  'a/b',
]

describe('identifiers', () => {
  it('refuses each column name that is not letters, digits and _', () => {
    for (const name of BAD_SQL) expect(() => sqlName(name), name).toThrow(OptionError)
    expect(sqlName('customer_id2')).toBe('customer_id2')
  })

  it('quotes for the dialect', () => {
    expect(quoteName('postgres', 'name')).toBe('"name"')
    expect(quoteName('mysql', 'name')).toBe('`name`')
    expect(quoteTable('sqlite', 'main.customers')).toBe('"main"."customers"')
    expect(() => quoteTable('postgres', 'a.b.c')).toThrow(OptionError)
    expect(() => quoteTable('postgres', 'a."b')).toThrow(OptionError)
  })

  it('refuses each Salesforce name that is not letters, digits and _', () => {
    for (const name of BAD_SF) expect(() => salesforceName(name), name).toThrow(OptionError)
    expect(salesforceName('App_Key__c')).toBe('App_Key__c')
  })

  it('escapes a SOQL text value', () => {
    expect(soqlString("O'Brien")).toBe("'O\\'Brien'")
    expect(soqlString("x' OR Name != '")).toBe("'x\\' OR Name != \\''")
    expect(soqlString('back\\slash')).toBe("'back\\\\slash'")
  })

  it('refuses a datetime that is not a datetime', () => {
    expect(soqlDateTime('2026-12-01T10:00:00.000Z')).toBe('2026-12-01T10:00:00.000Z')
    expect(soqlDateTime('2026-12-01T10:00:00+0000')).toBe('2026-12-01T10:00:00.000Z')
    for (const bad of ['2026-12-01', "2026-12-01T10:00:00Z OR Name != ''", 'now', '']) {
      expect(() => soqlDateTime(bad), bad).toThrow(OptionError)
    }
  })

  it('refuses a client with no API version', () => {
    const auth = () => ({ accessToken: 't', instanceUrl: 'https://example.invalid' })
    expect(() => new SalesforceClient({ auth } as never)).toThrow(OptionError)
    expect(() => new SalesforceClient({ auth, apiVersion: '1/../x' })).toThrow(OptionError)
  })
})

describe('the option values of the runs', () => {
  let db: TestDb
  let org: FakeSalesforce
  let client: SalesforceClient

  beforeAll(async () => {
    db = await openDb('sqlite', 'identifiers')
    ;({ org, client } = await openOrg())
  })
  afterAll(async () => {
    await org.stop()
    await db.close()
  })

  it('sends no request for an option that is not valid', async () => {
    const base = { client, executor: db.executor, ...FAST }
    const extractBase = { ...base, object: 'Account', table: 'sf_accounts', idColumn: 'sf_id' }
    const sides = { ...base, object: 'Account', table: 'customers', keyColumn: 'id' }
    const runs: (() => Promise<unknown>)[] = [
      () => extract({ ...extractBase, object: 'Account WHERE x', mapping: { Name: 'name' } }),
      () =>
        extract({
          ...extractBase,
          table: 'sf_accounts; DROP TABLE customers',
          mapping: { Name: 'name' },
        }),
      () => extract({ ...extractBase, idColumn: 'sf_id" = 1 --', mapping: { Name: 'name' } }),
      () => extract({ ...extractBase, mapping: { 'Name, Phone': 'name' } }),
      () => extract({ ...extractBase, mapping: { Name: 'name = 1' } }),
      () => extract({ ...extractBase, mapping: { Name: 'name' }, modstampField: 'a b' }),
      () => extract({ ...extractBase, mapping: {} }),
      () => extract({ ...extractBase, mapping: { Name: 'name', Industry: 'name' } }),
      () => relay({ ...sides, externalIdField: "K__c' OR ''='", mapping: { name: 'Name' } }),
      () => relay({ ...sides, externalIdField: 'App_Key__c', mapping: { 'name) --': 'Name' } }),
      () => relay({ ...sides, externalIdField: 'App_Key__c', mapping: { name: 'Na,me' } }),
      () =>
        relay({
          ...sides,
          externalIdField: 'App_Key__c',
          keyColumn: 'id; x',
          mapping: { name: 'Name' },
        }),
      () =>
        relay({
          ...sides,
          externalIdField: 'App_Key__c',
          mapping: { name: 'Name' },
          parentField: 'Other',
        }),
      () =>
        relay({
          ...sides,
          externalIdField: 'App_Key__c',
          mapping: { name: 'Name' },
          maxRecordsPerJob: 1.5,
        }),
      () => verify({ ...sides, externalIdField: 'App_Key__c', mapping: { 'name"': 'Name' } }),
      () => verify({ ...sides, externalIdField: 'App Key', mapping: { name: 'Name' } }),
      () => enqueue(db.executor, { object: 'Account; x', key: '1', op: 'upsert' }),
      () => enqueue(db.executor, { object: 'Account', key: '1', op: 'drop' as never }),
      () => enqueue(db.executor, { object: 'Account', key: '', op: 'upsert' }),
    ]
    const before = org.requests.length
    for (const [index, run] of runs.entries()) {
      await expect(run(), `run ${index}`).rejects.toBeInstanceOf(OptionError)
    }
    expect(org.requests.length).toBe(before)
    expect(await db.sql('SELECT count(*) AS n FROM bdm_sf_outbox')).toEqual([{ n: 0 }])
  })

  it('sends an awkward key as a SOQL text value, not as SOQL', async () => {
    org.insert('Account', { App_Key__c: "k' OR Name != '", Name: 'target' })
    org.insert('Account', { App_Key__c: 'other', Name: 'bystander' })
    await enqueue(db.executor, { object: 'Account', key: "k' OR Name != '", op: 'delete' })
    const result = await relay({
      client,
      executor: db.executor,
      object: 'Account',
      table: 'customers',
      keyColumn: 'id',
      externalIdField: 'App_Key__c',
      mapping: { name: 'Name' },
      ...FAST,
    })
    expect(result.done).toBe(1)
    expect(org.records('Account').map(record => record.Name)).toEqual(['bystander'])
  })
})
