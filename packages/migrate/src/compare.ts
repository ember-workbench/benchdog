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

/** A pair of values to compare, with the depth of the pair. */
type Pair = [unknown, unknown, number]

/** The stack of pairs stops a cyclic value at this depth, far above the depth of real data. */
const COMPARE_LIMIT = 1_000_000

/** Puts the pairs of two arrays on the stack, so that the first pair leaves it first. */
function pushItems(a: unknown[], b: unknown[], pairs: Pair[], depth: number): boolean {
  if (a.length !== b.length) return false
  for (let i = a.length - 1; i >= 0; i--) pairs.push([a[i], b[i], depth])
  return true
}

/** Puts the pairs of the values of two objects on the stack. The keys must be the same. */
function pushValues(a: object, b: object, pairs: Pair[], depth: number): boolean {
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  if (!keys.every(key => key in right)) return false
  for (let i = keys.length - 1; i >= 0; i--) pairs.push([left[keys[i]!], right[keys[i]!], depth])
  return true
}

/** The test of one pair of values. The pairs of their parts go on the stack. */
function samePair([expected, actual, depth]: Pair, rules: CompareRules, pairs: Pair[]): boolean {
  const a = normalOf(expected, rules)
  const b = normalOf(actual, rules)
  if (a == null || b == null) return a == null && b == null
  if (typeof a === 'number' && typeof b === 'number') return compareNumbers(a, b, rules)
  if (Array.isArray(a) || Array.isArray(b)) return pushParts(a, b, pairs, depth + 1)
  if (typeof a === 'object' && typeof b === 'object') return pushValues(a, b, pairs, depth + 1)
  return a === b
}

/** Two values of which one is an array: both must be arrays, with the same length. */
const pushParts = (a: unknown, b: unknown, pairs: Pair[], depth: number): boolean =>
  Array.isArray(a) && Array.isArray(b) && pushItems(a, b, pairs, depth)

/**
 * True when two values are the same under the rules. The verifier and the shadow reads use it
 * to compare the old side with the new side.
 *
 * Objects compare by key, in any order. Arrays compare in order. A boolean is not a number.
 * It uses no recursion, so a value of any real depth compares. A value that holds itself
 * stops with a RangeError.
 */
export function compareValues(
  expected: unknown,
  actual: unknown,
  rules: CompareRules = {},
): boolean {
  const pairs: Pair[] = [[expected, actual, 0]]
  while (pairs.length > 0) {
    const pair = pairs.pop()!
    if (pair[2] > COMPARE_LIMIT) throw new RangeError('Maximum call stack size exceeded')
    if (!samePair(pair, rules, pairs)) return false
  }
  return true
}
