import type { CompareRules } from './types.js'

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(?:Z|[+-]00:?00)?$/
const NUMERIC = /^-?\d+(?:\.\d+)?$/
const DIGITS = { s: 0, ms: 3, us: 6 } as const

function normalString(value: string, rules: CompareRules): unknown {
  let text = value
  // ASCII only, so that each language gives the same result.
  if (rules.trim) text = text.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, '')
  if (rules.emptyIsNull && text === '') return null
  if (rules.numericStrings && NUMERIC.test(text)) return Number(text)
  if (rules.timestampPrecision) {
    const match = TIMESTAMP.exec(text)
    if (match) {
      const digits = DIGITS[rules.timestampPrecision]
      const fraction = (match[3] ?? '').padEnd(digits, '0').slice(0, digits)
      return `${match[1]}T${match[2]}${digits > 0 ? `.${fraction}` : ''}Z`
    }
  }
  if (rules.caseInsensitive) text = text.replace(/[A-Z]/g, letter => letter.toLowerCase())
  return text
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
  const a = typeof expected === 'string' ? normalString(expected, rules) : expected
  const b = typeof actual === 'string' ? normalString(actual, rules) : actual
  if (a === null || b === null || a === undefined || b === undefined) return a == null && b == null
  if (typeof a === 'number' && typeof b === 'number') {
    if (rules.numericScale === undefined) return a === b
    return Math.abs(a - b) < 0.5 / 10 ** rules.numericScale
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => compareValues(item, b[index], rules))
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const left = a as Record<string, unknown>
    const right = b as Record<string, unknown>
    const keys = Object.keys(left)
    if (keys.length !== Object.keys(right).length) return false
    return keys.every(key => key in right && compareValues(left[key], right[key], rules))
  }
  return a === b
}
