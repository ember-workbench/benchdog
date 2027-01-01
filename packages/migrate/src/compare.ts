import type { CompareRules } from './types.js'

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(?:Z|[+-]00:?00)?$/
const NUMERIC = /^-?\d+(?:\.\d+)?$/
const DIGITS = { s: 0, ms: 3, us: 6 } as const

type Precision = NonNullable<CompareRules['timestampPrecision']>

/** A timestamp in one form, with the digits of the precision. Null for each other text. */
function timestampText(text: string, precision: Precision): string | null {
  const match = TIMESTAMP.exec(text)
  if (!match) return null
  const digits = DIGITS[precision]
  const fraction = (match[3] ?? '').padEnd(digits, '0').slice(0, digits)
  return `${match[1]}T${match[2]}${digits > 0 ? `.${fraction}` : ''}Z`
}

/** The rules for a text that is not empty and not a number. */
function normalText(text: string, rules: CompareRules): string {
  const { timestampPrecision: precision } = rules
  const timestamp = precision ? timestampText(text, precision) : null
  if (timestamp !== null) return timestamp
  return rules.caseInsensitive ? text.replace(/[A-Z]/g, letter => letter.toLowerCase()) : text
}

/** ASCII only, so that each language gives the same result. */
const isSpace = (char: string | undefined): boolean =>
  char !== undefined && ' \t\n\r\f\v'.includes(char)

/** The text with no spaces at its two ends. A loop, because a pattern is slow on many spaces. */
function trimmed(text: string): string {
  let start = 0
  let end = text.length
  while (isSpace(text[start])) start++
  while (end > start && isSpace(text[end - 1])) end--
  return text.slice(start, end)
}

function normalString(value: string, rules: CompareRules): unknown {
  const text = rules.trim ? trimmed(value) : value
  if (rules.emptyIsNull && text === '') return null
  if (rules.numericStrings && NUMERIC.test(text)) return Number(text)
  return normalText(text, rules)
}

const normal = (value: unknown, rules: CompareRules): unknown =>
  typeof value === 'string' ? normalString(value, rules) : value

const sameNumber = (a: number, b: number, { numericScale }: CompareRules): boolean =>
  numericScale === undefined ? a === b : Math.abs(a - b) < 0.5 / 10 ** numericScale

const sameList = (a: unknown[], b: unknown[], rules: CompareRules): boolean =>
  a.length === b.length && a.every((item, index) => compareValues(item, b[index], rules))

type Fields = Record<string, unknown>

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function sameFields(a: Fields, b: Fields, rules: CompareRules): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every(key => key in b && compareValues(a[key], b[key], rules))
}

/** Compares two values that are not null, after the rules for a string. */
function sameValue(a: unknown, b: unknown, rules: CompareRules): boolean {
  if (typeof a === 'number' && typeof b === 'number') return sameNumber(a, b, rules)
  if (Array.isArray(a) && Array.isArray(b)) return sameList(a, b, rules)
  if (isFields(a) && isFields(b)) return sameFields(a, b, rules)
  return a === b
}

/**
 * True when two values are the same under the rules. The verifier and the shadow reads use it
 * to compare the old side with the new side.
 *
 * Objects compare by key, in any order. Arrays compare in order. A boolean is not a number.
 */
export function compareValues(
  expected: unknown,
  actual: unknown,
  rules: CompareRules = {},
): boolean {
  const a = normal(expected, rules)
  const b = normal(actual, rules)
  if (a == null || b == null) return a == null && b == null
  return sameValue(a, b, rules)
}
