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
  const asBoolean = sameBoolean(sqlValue, salesforceText)
  if (asBoolean !== undefined) return asBoolean
  if (typeof sqlValue === 'number' || typeof sqlValue === 'bigint') {
    return NUMBER.test(salesforceText) && Number(sqlValue) === Number(salesforceText)
  }
  if (sqlValue instanceof Date) return sqlValue.getTime() === Date.parse(salesforceText)
  return String(sqlValue as string) === salesforceText
}

/** The compare of a SQL boolean, 0 or 1 with `true` or `false`. Undefined: it does not apply. */
function sameBoolean(sqlValue: unknown, salesforceText: string): boolean | undefined {
  if (salesforceText !== 'true' && salesforceText !== 'false') return undefined
  if (typeof sqlValue === 'boolean') return sqlValue === (salesforceText === 'true')
  if (sqlValue === 0 || sqlValue === 1) return (sqlValue === 1) === (salesforceText === 'true')
  return undefined
}

/**
 * Compares SQL rows with Salesforce records off the platform. It extracts the External ID
 * and the mapped fields with a Bulk query job, then compares each field with the SQL row.
 * It keeps the Salesforce side in memory: give `keys` for a large object.
 */
interface Context {
  options: VerifyOptions
  db: Db
  object: string
  table: string
  keyName: string
  externalId: string
  pairs: { name: string; column: string; field: string }[]
  sampleSize: number
  lookupChunk: number
  pageSize: number
  keys: string[] | undefined
  result: VerifyResult
}

/** The state of the compare of the SQL rows: the records of the org and the keys seen. */
interface Compare {
  context: Context
  records: Map<string, Map<string, string>>
  seen: Set<string>
}

function createContext(options: VerifyOptions): Context {
  const { dialect } = options.executor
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
  return {
    options,
    db: new Db(options.executor),
    object,
    table,
    keyName,
    externalId,
    pairs,
    sampleSize,
    lookupChunk,
    pageSize,
    keys: options.keys?.map(key => String(key)),
    result: {
      compared: 0,
      matched: 0,
      mismatched: 0,
      missingInSalesforce: 0,
      missingInSql: 0,
      sample: [],
    },
  }
}

/** The Salesforce side: the records by External ID, with the field names in lower case. */
async function readRecords(context: Context): Promise<Map<string, Map<string, string>>> {
  const { externalId, keys, object, pairs } = context
  const selected = [...new Set([externalId, ...pairs.map(pair => pair.field)])]
  const base = `SELECT ${selected.join(', ')} FROM ${object} WHERE `
  const queries =
    keys === undefined
      ? [`${base}${externalId} != null`]
      : chunks([...new Set(keys)], context.lookupChunk).map(
          part => `${base}${externalId} IN (${part.map(soqlString).join(', ')})`,
        )
  const records = new Map<string, Map<string, string>>()
  for (const soql of queries) {
    for await (const record of context.options.client.queryRecords(soql, context.options)) {
      const byField = new Map(
        Object.entries(record).map(([name, value]) => [name.toLowerCase(), value]),
      )
      const key = byField.get(externalId.toLowerCase())
      if (key !== undefined && key !== '') records.set(key, byField)
    }
  }
  return records
}

function note(context: Context, mismatch: Mismatch): void {
  if (context.result.sample.length < context.sampleSize) context.result.sample.push(mismatch)
}

/** Compares the fields of one row with its record. It returns true when all are the same. */
function compareFields(
  context: Context,
  row: Record<string, unknown>,
  record: Map<string, string>,
): boolean {
  const key = String(row.c0)
  let same = true
  context.pairs.forEach((pair, index) => {
    const sql = row[`c${index + 1}`]
    const salesforce = record.get(pair.field.toLowerCase()) ?? ''
    const compare = context.options.compare?.[pair.name] ?? sameValue
    if (compare(sql, salesforce)) return
    same = false
    note(context, { key, kind: 'value', column: pair.name, field: pair.field, sql, salesforce })
  })
  return same
}

function compareRow(state: Compare, row: Record<string, unknown>): void {
  const { context } = state
  const { result } = context
  const key = String(row.c0)
  state.seen.add(key)
  const record = state.records.get(key)
  if (record === undefined) {
    result.missingInSalesforce += 1
    note(context, {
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
  if (compareFields(context, row, record)) result.matched += 1
  else result.mismatched += 1
}

/** The SQL side. With keys, it reads the rows of the keys. Else it reads all the rows by page. */
async function compareSql(state: Compare): Promise<void> {
  const { context } = state
  const { db, keyName, keys, pageSize, pairs, table } = context
  const select = [keyName, ...pairs.map(pair => pair.column)]
    .map((column, index) => `${column} AS c${index}`)
    .join(', ')
  if (keys !== undefined) {
    for (const part of chunks([...new Set(keys)], SQL_IN_CHUNK)) {
      const rows = await db.select(
        `SELECT ${select} FROM ${table} WHERE ${keyName} IN (${marks(part.length)})`,
        part,
      )
      rows.forEach(row => compareRow(state, row))
    }
    return
  }
  let last: unknown = null
  for (;;) {
    const rows = await db.select(
      `SELECT ${select} FROM ${table} ${last === null ? '' : `WHERE ${keyName} > ?`}
       ORDER BY ${keyName} LIMIT ${pageSize}`,
      last === null ? [] : [last],
    )
    rows.forEach(row => compareRow(state, row))
    if (rows.length < pageSize) break
    last = rows.at(-1)?.c0
  }
}

/**
 * Compares SQL rows with Salesforce records off the platform. It extracts the External ID
 * and the mapped fields with a Bulk query job, then compares each field with the SQL row.
 * It keeps the Salesforce side in memory: give `keys` for a large object.
 */
export async function verify(options: VerifyOptions): Promise<VerifyResult> {
  const context = createContext(options)
  // 1. The Salesforce side.
  const state: Compare = { context, records: await readRecords(context), seen: new Set<string>() }
  // 2. The SQL side.
  await compareSql(state)
  // 3. The records that have no SQL row.
  for (const key of state.records.keys()) {
    if (state.seen.has(key)) continue
    context.result.missingInSql += 1
    note(context, {
      key,
      kind: 'missing_in_sql',
      column: null,
      field: null,
      sql: null,
      salesforce: key,
    })
  }
  return context.result
}
