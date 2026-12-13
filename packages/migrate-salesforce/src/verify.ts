import { Db } from '@benchdog-ts/migrate-node'
import type { Executor } from '@benchdog-ts/migrate-node'

import type { SalesforceClient, WaitOptions } from './client.js'
import { OptionError } from './errors.js'
import {
  positiveInteger,
  quoteName,
  quoteTable,
  salesforceName,
  soqlString,
} from './identifiers.js'
import { SQL_IN_CHUNK, chunks, marks } from './tables.js'

export interface VerifyOptions extends WaitOptions {
  client: SalesforceClient
  executor: Executor
  /** The API name of the Salesforce object. */
  object: string
  /** The SQL table of the app rows. It can be `schema.table`. */
  table: string
  /** The SQL column of the app key. */
  keyColumn: string
  /** The External ID field that holds the app key. */
  externalIdField: string
  /** The SQL column for each Salesforce field to compare: `{ name: 'Name' }`. */
  mapping: Record<string, string>
  /** The keys to compare. With no keys, the check compares all the rows and all the records. */
  keys?: readonly (string | number | bigint)[]
  /** The most mismatches in the sample. */
  sampleSize?: number
  /** The most keys in one SOQL query. */
  lookupChunk?: number
  /** The rows of one SQL page when the check compares all the rows. */
  sqlPageSize?: number
  /** Replaces the default compare of one column. */
  compare?: Record<string, (sqlValue: unknown, salesforceText: string) => boolean>
}

export interface Mismatch {
  key: string
  /** `value`: a field is not the same. `missing`: one side does not have the key. */
  kind: 'value' | 'missing_in_salesforce' | 'missing_in_sql'
  column: string | null
  field: string | null
  sql: unknown
  salesforce: string | null
}

export interface VerifyResult {
  /** The keys that are on the two sides. */
  compared: number
  matched: number
  /** The keys that are on the two sides with one field or more that is not the same. */
  mismatched: number
  missingInSalesforce: number
  missingInSql: number
  /** The first mismatches, up to `sampleSize`. */
  sample: Mismatch[]
}

export const DEFAULT_SAMPLE_SIZE = 20
export const DEFAULT_SQL_PAGE_SIZE = 1000

const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/

/**
 * The default compare of a SQL value with the CSV text of a Salesforce field.
 *
 * - NULL and `''` are the same: Salesforce has no empty text.
 * - A boolean, or 0 or 1, is the same as `true` or `false`.
 * - A number is the same as a text with the same numeric value.
 * - A Date is the same as a text with the same instant.
 * - Any other value compares as text.
 */
export function sameValue(sqlValue: unknown, salesforceText: string): boolean {
  if (sqlValue === null || sqlValue === undefined || sqlValue === '') return salesforceText === ''
  if (salesforceText === 'true' || salesforceText === 'false') {
    if (typeof sqlValue === 'boolean') return sqlValue === (salesforceText === 'true')
    if (sqlValue === 0 || sqlValue === 1) return (sqlValue === 1) === (salesforceText === 'true')
  }
  if (typeof sqlValue === 'number' || typeof sqlValue === 'bigint') {
    return NUMBER.test(salesforceText) && Number(sqlValue) === Number(salesforceText)
  }
  if (sqlValue instanceof Date) return sqlValue.getTime() === Date.parse(salesforceText)
  if (typeof sqlValue === 'boolean') return String(sqlValue) === salesforceText
  return String(sqlValue as string) === salesforceText
}

/**
 * Compares SQL rows with Salesforce records off the platform. It extracts the External ID
 * and the mapped fields with a Bulk query job, then compares each field with the SQL row.
 * It keeps the Salesforce side in memory: give `keys` for a large object.
 */
export async function verify(options: VerifyOptions): Promise<VerifyResult> {
  const { client, executor } = options
  const { dialect } = executor
  const object = salesforceName(options.object, 'object')
  const table = quoteTable(dialect, options.table)
  const keyName = quoteName(dialect, options.keyColumn)
  const externalId = salesforceName(options.externalIdField)
  const pairs = Object.entries(options.mapping ?? {}).map(([column, field]) => ({
    name: column,
    column: quoteName(dialect, column),
    field: salesforceName(field),
  }))
  if (pairs.length === 0) throw new OptionError('The mapping of the check is empty.')
  const sampleSize = positiveInteger(options.sampleSize ?? DEFAULT_SAMPLE_SIZE, 'sampleSize')
  const lookupChunk = positiveInteger(options.lookupChunk ?? 200, 'lookupChunk')
  const pageSize = positiveInteger(options.sqlPageSize ?? DEFAULT_SQL_PAGE_SIZE, 'sqlPageSize')
  const keys = options.keys?.map(key => String(key))
  const db = new Db(executor)

  // 1. The Salesforce side.
  const selected = [...new Set([externalId, ...pairs.map(pair => pair.field)])]
  const base = `SELECT ${selected.join(', ')} FROM ${object} WHERE `
  const queries =
    keys === undefined
      ? [`${base}${externalId} != null`]
      : chunks([...new Set(keys)], lookupChunk).map(
          part => `${base}${externalId} IN (${part.map(soqlString).join(', ')})`,
        )
  const records = new Map<string, Map<string, string>>()
  for (const soql of queries) {
    for await (const record of client.queryRecords(soql, options)) {
      const byField = new Map(
        Object.entries(record).map(([name, value]) => [name.toLowerCase(), value]),
      )
      const key = byField.get(externalId.toLowerCase())
      if (key !== undefined && key !== '') records.set(key, byField)
    }
  }

  const result: VerifyResult = {
    compared: 0,
    matched: 0,
    mismatched: 0,
    missingInSalesforce: 0,
    missingInSql: 0,
    sample: [],
  }
  const note = (mismatch: Mismatch): void => {
    if (result.sample.length < sampleSize) result.sample.push(mismatch)
  }
  const select = [keyName, ...pairs.map(pair => pair.column)]
    .map((column, index) => `${column} AS c${index}`)
    .join(', ')
  const seen = new Set<string>()
  const compareRow = (row: Record<string, unknown>): void => {
    const key = String(row.c0)
    seen.add(key)
    const record = records.get(key)
    if (record === undefined) {
      result.missingInSalesforce += 1
      note({
        key,
        kind: 'missing_in_salesforce',
        column: null,
        field: null,
        sql: null,
        salesforce: null,
      })
      return
    }
    result.compared += 1
    let same = true
    pairs.forEach((pair, index) => {
      const sql = row[`c${index + 1}`]
      const salesforce = record.get(pair.field.toLowerCase()) ?? ''
      const compare = options.compare?.[pair.name] ?? sameValue
      if (compare(sql, salesforce)) return
      same = false
      note({ key, kind: 'value', column: pair.name, field: pair.field, sql, salesforce })
    })
    if (same) result.matched += 1
    else result.mismatched += 1
  }

  // 2. The SQL side.
  if (keys !== undefined) {
    for (const part of chunks([...new Set(keys)], SQL_IN_CHUNK)) {
      const rows = await db.select(
        `SELECT ${select} FROM ${table} WHERE ${keyName} IN (${marks(part.length)})`,
        part,
      )
      rows.forEach(compareRow)
    }
  } else {
    let last: unknown = null
    for (;;) {
      const rows = await db.select(
        `SELECT ${select} FROM ${table} ${last === null ? '' : `WHERE ${keyName} > ?`}
         ORDER BY ${keyName} LIMIT ${pageSize}`,
        last === null ? [] : [last],
      )
      rows.forEach(compareRow)
      if (rows.length < pageSize) break
      last = rows.at(-1)?.c0
    }
  }

  // 3. The records that have no SQL row.
  for (const key of records.keys()) {
    if (seen.has(key)) continue
    result.missingInSql += 1
    note({ key, kind: 'missing_in_sql', column: null, field: null, sql: null, salesforce: key })
  }
  return result
}
