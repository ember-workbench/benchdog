import type { CompareRules } from './types.js'

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(?:Z|[+-]00:?00)?$/
const NUMERIC = /^-?\d+(?:\.\d+)?$/
const DIGITS = { s: 0, ms: 3, us: 6 } as const

/** A timestamp in the form of the rules: the same number of digits, and the zone Z. */
function normalTimestamp(text: string, precision: 's' | 'ms' | 'us'): string | null {
  const match = TIMESTAMP.exec(text)
  if (!match) return null
  const digits = DIGITS[precision]
  const fraction = (match[3] ?? '').padEnd(digits, '0').slice(0, digits)
  return `${match[1]}T${match[2]}${digits > 0 ? `.${fraction}` : ''}Z`
}

function normalString(value: string, rules: CompareRules): unknown {
  let text = value
  // ASCII only, so that each language gives the same result.
  if (rules.trim) text = text.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, '')
  if (rules.emptyIsNull && text === '') return null
  if (rules.numericStrings && NUMERIC.test(text)) return Number(text)
  const timestamp = rules.timestampPrecision && normalTimestamp(text, rules.timestampPrecision)
  if (timestamp) return timestamp
  if (rules.caseInsensitive) text = text.replace(/[A-Z]/g, letter => letter.toLowerCase())
  return text
}

function compareNumbers(a: number, b: number, rules: CompareRules): boolean {
  if (rules.numericScale === undefined) return a === b
  return Math.abs(a - b) < 0.5 / 10 ** rules.numericScale
}

const normalOf = (value: unknown, rules: CompareRules): unknown =>
  typeof value === 'string' ? normalString(value, rules) : value

/** The result for two containers: null when they have the same shape, else false. */
function compareShape(a: object, b: object): boolean | null {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length ? null : false
  }
  return Object.keys(a).length === Object.keys(b).length ? null : false
}

/**
 * The result for two values that need no look at their parts: a missing value, numbers, values
 * of different kinds, and containers of a different shape. It gives null for two arrays of the
 * same length, or two objects with the same keys.
 */
function compareShallow(a: unknown, b: unknown, rules: CompareRules): boolean | null {
  if (a == null || b == null) return a == null && b == null
  if (typeof a === 'number' && typeof b === 'number') return compareNumbers(a, b, rules)
  if (Array.isArray(a) || Array.isArray(b)) return compareShape(a, b as object)
  if (typeof a !== 'object' || typeof b !== 'object') return a === b
  return compareShape(a, b)
}

/**
 * True when two values are the same under the rules. The verifier and the shadow reads use it
 * to compare the old side with the new side.
 *
 * Objects compare by key, in any order. Arrays compare in order. A boolean is not a number.
 * The recursion uses as few frames for each level as the first version did.
 */
export function compareValues(
  expected: unknown,
  actual: unknown,
  rules: CompareRules = {},
): boolean {
  const a = normalOf(expected, rules)
  const b = normalOf(actual, rules)
  const shallow = compareShallow(a, b, rules)
  if (shallow !== null) return shallow
  if (Array.isArray(a)) {
    return a.every((item, index) => compareValues(item, (b as unknown[])[index], rules))
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  return Object.keys(left).every(key => key in right && compareValues(left[key], right[key], rules))
}
