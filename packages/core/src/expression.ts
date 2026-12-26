import { bucket } from './bucket.js'
import { own } from './own.js'
import type { Actor, Expression, Json } from './types.js'

/** A point in time, as seconds since the Unix epoch (SPEC section 6.1). */
class Time {
  constructor(readonly seconds: number) {}
}

type Value = null | boolean | number | string | Time | Json[] | { [key: string]: Json }

/** What an expression can read. */
export interface ExpressionScope {
  flagKey: string
  actor: Actor | undefined
  now: number
  segments: Record<string, Expression>
}

/** A result is truthy when it is not `null` and not `false` (SPEC section 6.1). */
export const truthy = (value: unknown): boolean => value !== null && value !== false

const isNumber = (v: Value): v is number => typeof v === 'number'
const isString = (v: Value): v is string => typeof v === 'string'

const equal = (a: Value, b: Value): boolean => {
  if (a instanceof Time || b instanceof Time)
    return a instanceof Time && b instanceof Time && a.seconds === b.seconds
  if (a === null || typeof a !== 'object') return a === b
  return false
}

// Strings order by code point, as Ruby compares UTF-8 bytes. JavaScript's `<` compares UTF-16
// code units, which gives another order for characters outside the Basic Multilingual Plane.
const compareStrings = (a: string, b: string): number => {
  const x = [...a]
  const y = [...b]
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!
    if (d !== 0) return d
  }
  return x.length - y.length
}

const compare = (a: Value, b: Value): number | null => {
  if (isNumber(a) && isNumber(b)) return a - b
  if (isString(a) && isString(b)) return compareStrings(a, b)
  if (a instanceof Time && b instanceof Time) return a.seconds - b.seconds
  return null
}

const ordered =
  (test: (d: number) => boolean) =>
  (a: Value, b: Value): boolean => {
    const d = compare(a, b)
    return d !== null && test(d)
  }

const formatTime = (seconds: number): string =>
  new Date(seconds * 1000).toISOString().replace(/\.000Z$/, 'Z')

/** `String(x)` of SPEC section 6.5. */
export const stringOf = (value: Value): string => {
  if (value === null) return ''
  if (value instanceof Time) return formatTime(value.seconds)
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

const toTime = (value: Value): Time | null => {
  if (isNumber(value)) return new Time(value)
  if (isString(value)) {
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? null : new Time(ms / 1000)
  }
  return null
}

const DECIMAL = /^-?\d+(\.\d+)?$/

type Fn = (args: Value[], scope: ExpressionScope, visiting: Set<string>) => Value

const fixed =
  (arity: number, fn: (...args: Value[]) => Value): Fn =>
  args =>
    args.length === arity ? fn(...args) : null

const FUNCTIONS: Record<string, Fn> = {
  All: args => args.every(truthy),
  Any: args => args.some(truthy),
  Equal: fixed(2, (a, b) => equal(a!, b!)),
  NotEqual: fixed(2, (a, b) => !equal(a!, b!)),
  GreaterThan: fixed(
    2,
    ordered(d => d > 0),
  ),
  GreaterThanOrEqualTo: fixed(
    2,
    ordered(d => d >= 0),
  ),
  LessThan: fixed(
    2,
    ordered(d => d < 0),
  ),
  LessThanOrEqualTo: fixed(
    2,
    ordered(d => d <= 0),
  ),
  Boolean: fixed(1, v => v === true || v === 1 || v === 'true' || v === '1'),
  Number: fixed(1, v => (isNumber(v) ? v : isString(v) && DECIMAL.test(v) ? Number(v) : null)),
  String: fixed(1, v => stringOf(v!)),
  Time: fixed(1, v => toTime(v!)),
  Now: (args, scope) => (args.length === 0 ? new Time(scope.now) : null),
  Property: (args, scope) => {
    if (args.length !== 1 || !scope.actor) return null
    const name = stringOf(args[0]!)
    if (name === 'flipper_id') return scope.actor.id
    const { attributes } = scope.actor
    return attributes ? (own(attributes, name) ?? null) : null
  },
  PercentageOfActors: (args, scope) => {
    if (args.length !== 2) return null
    const [text, percentage] = args
    if (!isNumber(percentage!)) return false
    return bucket(scope.flagKey + stringOf(text!)) < percentage * 1000
  },
  Segment: (args, scope, visiting) => {
    if (args.length !== 1) return null
    const name = stringOf(args[0]!)
    const segment = own(scope.segments, name)
    if (segment === undefined || visiting.has(name)) return null
    visiting.add(name)
    try {
      return run(segment, scope, visiting)
    } finally {
      visiting.delete(name)
    }
  },
}

function run(expression: Expression, scope: ExpressionScope, visiting: Set<string>): Value {
  if (expression === null || typeof expression !== 'object') return expression
  const names = Object.keys(expression)
  if (names.length !== 1) return null
  const name = names[0]!
  const fn = own(FUNCTIONS, name)
  if (!fn) return null
  const raw = expression[name]!
  const args = (Array.isArray(raw) ? raw : [raw]).map(arg => run(arg, scope, visiting))
  return fn(args, scope, visiting)
}

/** Evaluates an expression (SPEC section 6). */
export function evaluateExpression(expression: Expression, scope: ExpressionScope): unknown {
  return run(expression, scope, new Set())
}
