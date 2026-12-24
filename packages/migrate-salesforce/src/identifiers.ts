import type { Dialect } from '@benchdog-ts/migrate-node'

import { OptionError } from './errors.js'

const SQL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const SALESFORCE_NAME = /^[A-Za-z][A-Za-z0-9_]*$/
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/

/**
 * Checks the name of a column. The name has letters, digits and `_` only, so it cannot hold
 * SQL. It gives the name back.
 */
export function sqlName(name: string, what = 'column'): string {
  if (typeof name !== 'string' || !SQL_NAME.test(name) || name.length > 63) {
    throw new OptionError(`The ${what} name ${JSON.stringify(name)} is not valid.`)
  }
  return name
}

/** Quotes a checked column name for the dialect. */
export function quoteName(dialect: Dialect, name: string, what = 'column'): string {
  const checked = sqlName(name, what)
  return dialect === 'mysql' ? `\`${checked}\`` : `"${checked}"`
}

/** Quotes a table name. The name can have one schema part: `schema.table`. */
export function quoteTable(dialect: Dialect, name: string): string {
  if (typeof name !== 'string') throw new OptionError('The table name is not valid.')
  const parts = name.split('.')
  if (parts.length > 2)
    throw new OptionError(`The table name ${JSON.stringify(name)} is not valid.`)
  return parts.map(part => quoteName(dialect, part, 'table')).join('.')
}

/**
 * Checks the API name of a Salesforce object or field. The name has letters, digits and `_`
 * only, so it cannot hold SOQL or a URL path. It gives the name back.
 */
export function salesforceName(name: string, what = 'field'): string {
  if (typeof name !== 'string' || !SALESFORCE_NAME.test(name)) {
    throw new OptionError(`The Salesforce ${what} name ${JSON.stringify(name)} is not valid.`)
  }
  return name
}

/** A SOQL string literal. It escapes the backslash, the quote and the control characters. */
export function soqlString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
  return `'${escaped}'`
}

/** A SOQL datetime literal in UTC. It refuses a text that is not a date and a time. */
export function soqlDateTime(value: string): string {
  if (typeof value !== 'string' || !DATETIME.test(value) || Number.isNaN(Date.parse(value))) {
    throw new OptionError(`The datetime ${JSON.stringify(value)} is not valid.`)
  }
  return new Date(value).toISOString()
}

/** A whole number that is 1 or more. */
export function positiveInteger(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new OptionError(`${what} must be a whole number that is 1 or more.`)
  }
  return value
}
