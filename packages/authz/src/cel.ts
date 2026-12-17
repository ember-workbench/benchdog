import { evalCondition } from './condition.js'
import type { Condition, Operand } from './types.js'

const isRef = (x: Operand): x is { ref: string } =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

const literal = (x: unknown): string =>
  Array.isArray(x) ? `[${x.map(literal).join(', ')}]` : JSON.stringify(x)

const isNumber = (x: string) => `(type(${x}) == int || type(${x}) == uint || type(${x}) == double)`

const COMPARE: Record<string, string> = { lt: '<', lte: '<=', gt: '>', gte: '>=' }

type Ref = (path: string) => string

/** True when the result is known without the references. */
const isKnown = (op: string, l: Operand, r: Operand): boolean =>
  (!isRef(l) && !isRef(r)) ||
  (op in COMPARE && [l, r].some(o => !isRef(o) && typeof o !== 'number')) ||
  (op === 'in' && !isRef(r) && !Array.isArray(r))

/** A comparison, with a number type guard for each reference. */
const writeCompare = (op: string, operands: Operand[], texts: string[]): string => {
  const [a, b] = texts
  const guards = operands.flatMap((o, i) => (isRef(o) ? [isNumber(i === 0 ? a : b)] : []))
  return `(${[...guards, `${a} ${COMPARE[op]} ${b}`].join(' && ')})`
}

/** One comparison, with the references written by `ref`. */
const writeTest = (x: Condition, ref: Ref): string => {
  const op = Object.keys(x)[0]!
  const [l, r] = (x as Record<string, [Operand, Operand]>)[op]!
  if (isKnown(op, l, r)) return String(evalCondition(x, {}))
  const a = isRef(l) ? ref(l.ref) : literal(l)
  const b = isRef(r) ? ref(r.ref) : literal(r)
  if (op === 'eq') return `(${a} == ${b})`
  if (op === 'ne') return `(${a} != ${b})`
  if (op === 'in') return isRef(r) ? `(type(${b}) == list && ${a} in ${b})` : `(${a} in ${b})`
  if (COMPARE[op]) return writeCompare(op, [l, r], [a, b])
  throw new Error(`Authz: "${op}" is not a condition of SPEC 11.3.`)
}

/**
 * Writes a condition (SPEC 11.3) as a CEL expression, for the engines that use CEL (Cerbos and
 * OpenFGA). `ref` writes a reference; it must give `null` for a missing value. Each comparison
 * has a type guard, so that a CEL error never takes the place of `false`: under `!`, an error
 * does not give `true`. When the result is known without the references (two literals, or a
 * literal that makes a comparison false), it is written as `true` or `false`, because the CEL
 * type check rejects some of these expressions.
 */
export function celCondition(c: Condition, ref: Ref): string {
  const write = (x: Condition): string => {
    if (typeof x === 'boolean') return String(x)
    const op = Object.keys(x)[0]!
    if (op === 'and' || op === 'or') {
      const parts = (x as Record<string, Condition[]>)[op]!.map(write)
      return `(${parts.join(op === 'and' ? ' && ' : ' || ')})`
    }
    if (op === 'not') return `!${write((x as { not: Condition }).not)}`
    return writeTest(x, ref)
  }
  return write(c)
}
