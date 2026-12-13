import { OptionError } from './errors.js'

/**
 * The text that the Bulk API reads as "set this field to null" in an ingest job. An empty
 * field means "do not change the field". Check this against the Bulk API 2.0 guide of the org.
 */
export const INGEST_NULL = '#N/A'

export interface CsvWriteOptions {
  /**
   * The text for a null value. There is no default: the caller makes the choice. Use
   * `INGEST_NULL` to clear a field in Salesforce. Use `''` to leave the field as it is.
   */
  nullMarker: string
}

const NEEDS_QUOTES = /[",\r\n]|^\s|\s$/

function cell(value: string | null, nullMarker: string): string {
  const text = value === null ? nullMarker : value
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * Writes CSV with a header row, commas and LF line ends. Each row has one value for each
 * header. A value with a quote, a comma, a line end or a space at an end gets quotes.
 */
export function writeCsv(
  header: readonly string[],
  rows: readonly (readonly (string | null)[])[],
  options: CsvWriteOptions,
): string {
  if (typeof options?.nullMarker !== 'string') {
    throw new OptionError('writeCsv needs the nullMarker option.')
  }
  const lines = [header.map(name => cell(name, '')).join(',')]
  for (const row of rows) {
    if (row.length !== header.length) {
      throw new OptionError(`A CSV row has ${row.length} values for ${header.length} headers.`)
    }
    lines.push(row.map(value => cell(value, options.nullMarker)).join(','))
  }
  return `${lines.join('\n')}\n`
}

/**
 * Reads CSV into rows of text. It reads LF and CRLF line ends, quoted values, and a quote as
 * two quotes. The first row is the header. It does not change the values.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  // True when the current row has a character or a separator.
  let started = false
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0
  for (; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char !== '"') value += char
      else if (text[index + 1] === '"') {
        value += '"'
        index++
      } else quoted = false
    } else if (char === '"') {
      quoted = true
      started = true
    } else if (char === ',') {
      row.push(value)
      value = ''
      started = true
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++
      row.push(value)
      rows.push(row)
      row = []
      value = ''
      started = false
    } else {
      value += char
      started = true
    }
  }
  if (quoted) throw new OptionError('The CSV ends in a quoted value.')
  if (started) {
    row.push(value)
    rows.push(row)
  }
  return rows
}

/** Reads CSV into one record for each row after the header: the values by header name. */
export function parseCsvRecords(text: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(text)
  if (header === undefined) return []
  return rows.map(row => {
    const record: Record<string, string> = {}
    header.forEach((name, index) => (record[name] = row[index] ?? ''))
    return record
  })
}
