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

interface CsvState {
  rows: string[][]
  row: string[]
  value: string
  quoted: boolean
  /** True when the current row has a character or a separator. */
  started: boolean
}

function endRow(state: CsvState): void {
  state.row.push(state.value)
  state.rows.push(state.row)
  state.row = []
  state.value = ''
  state.started = false
}

/** Reads one character inside a quoted value. It returns the index of the last character used. */
function readQuoted(state: CsvState, text: string, index: number): number {
  if (text[index] !== '"') state.value += text[index]
  else if (text[index + 1] === '"') {
    state.value += '"'
    return index + 1
  } else state.quoted = false
  return index
}

/** Reads one character outside a quoted value. It returns the index of the last character used. */
function readPlain(state: CsvState, text: string, index: number): number {
  const char = text[index]
  if (char === '"') {
    state.quoted = true
    state.started = true
  } else if (char === ',') {
    state.row.push(state.value)
    state.value = ''
    state.started = true
  } else if (char === '\n' || char === '\r') {
    const last = char === '\r' && text[index + 1] === '\n' ? index + 1 : index
    endRow(state)
    return last
  } else {
    state.value += char
    state.started = true
  }
  return index
}

/**
 * Reads CSV into rows of text. It reads LF and CRLF line ends, quoted values, and a quote as
 * two quotes. The first row is the header. It does not change the values.
 */
export function parseCsv(text: string): string[][] {
  const state: CsvState = { rows: [], row: [], value: '', quoted: false, started: false }
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0
  for (; index < text.length; index++) {
    index = state.quoted ? readQuoted(state, text, index) : readPlain(state, text, index)
  }
  if (state.quoted) throw new OptionError('The CSV ends in a quoted value.')
  if (state.started) {
    state.row.push(state.value)
    state.rows.push(state.row)
  }
  return state.rows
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
