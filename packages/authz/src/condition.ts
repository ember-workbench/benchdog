import type { Condition, Operand, Ref } from './types.js'

/** The values that references read: `principal`, `resource` and `context` (SPEC 11.3). */
export type Scope = Partial<Record<'principal' | 'resource' | 'context', unknown>>

const isRef = (x: unknown): x is Ref =>
  typeof x === 'object' && x !== null && !Array.isArray(x) && 'ref' in x

/** A value that a reference cannot read yet (in a partial evaluation). */
const UNKNOWN = Symbol('unknown')

function read(scope: Scope, path: string): unknown {
  let value: unknown = scope
  for (const part of path.split('.')) {
    if (value === UNKNOWN) return UNKNOWN
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
    if (!(part in value)) return value === scope ? UNKNOWN : null
    value = (value as Record<string, unknown>)[part]
  }
  return value === undefined ? null : value
}

const value = (x: Operand, scope: Scope): unknown => (isRef(x) ? read(scope, x.ref) : x)

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null

const arrayEqual = (a: unknown[], b: unknown[]): boolean =>
  a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]))

const objectEqual = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
  const ka = Object.keys(a).sort()
  return jsonEqual(ka, Object.keys(b).sort()) && ka.every(k => jsonEqual(a[k], b[k]))
}

/** JSON equality (SPEC 11.3.1). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && arrayEqual(a, b)
  }
  if (isObject(a) && isObject(b)) return objectEqual(a, b)
  return a === b
}

const ORDER: Record<string, (a: number, b: number) => boolean> = {
  lt: (a, b) => a < b,
  lte: (a, b) => a <= b,
  gt: (a, b) => a > b,
  gte: (a, b) => a >= b,
}

function compare(op: string, a: unknown, b: unknown): boolean {
  switch (op) {
    case 'eq':
      return jsonEqual(a, b)
    case 'ne':
      return !jsonEqual(a, b)
    case 'in':
      return Array.isArray(b) && b.some(x => jsonEqual(a, x))
  }
  if (typeof a !== 'number' || typeof b !== 'number') return false
  return (Object.hasOwn(ORDER, op) ? ORDER[op]! : ORDER.gte!)(a, b)
}

const opOf = (c: Exclude<Condition, boolean>): string => Object.keys(c)[0]!

/** Evaluates a condition (SPEC 11.3). A reference to a missing value is `null`. */
export function evalCondition(c: Condition, scope: Scope): boolean {
  const out = partial(c, scope)
  // A root that the scope does not have is null, as any other missing value.
  return typeof out === 'boolean' ? out : evalCondition(out, fill(scope))
}

const fill = (scope: Scope): Scope => ({
  principal: scope.principal ?? null,
  resource: scope.resource ?? null,
  context: scope.context ?? null,
})

/**
 * Partial evaluation: replaces each reference that the scope can read with its value, and
 * simplifies. References to a root that the scope does not have (for example `resource` in a
 * plan) stay in the result.
 */
export function partial(c: Condition, scope: Scope): Condition {
  if (typeof c === 'boolean') return c
  const op = opOf(c)
  if (op === 'and' || op === 'or') {
    const parts = (c as Record<string, Condition[]>)[op]!.map(x => partial(x, scope))
    return combine(op, parts)
  }
  if (op === 'not') return negate(partial((c as { not: Condition }).not, scope))
  const [x, y] = (c as Record<string, [Operand, Operand]>)[op]!
  const a = value(x, scope)
  const b = value(y, scope)
  if (a === UNKNOWN || b === UNKNOWN) {
    const keep = (operand: Operand, v: unknown): Operand =>
      v === UNKNOWN ? operand : (v as Operand)
    return { [op]: [keep(x, a), keep(y, b)] } as Condition
  }
  return compare(op, a, b)
}

/** `and` or `or` with constant folding. */
export function combine(op: 'and' | 'or', parts: Condition[]): Condition {
  const unit = op === 'and'
  const rest: Condition[] = []
  for (const p of parts) {
    if (p === !unit) return !unit
    if (p === unit) continue
    rest.push(p)
  }
  if (rest.length === 0) return unit
  if (rest.length === 1) return rest[0]!
  return (op === 'and' ? { and: rest } : { or: rest }) as Condition
}

export function negate(c: Condition): Condition {
  if (typeof c === 'boolean') return !c
  if ('not' in c) return c.not
  return { not: c }
}
