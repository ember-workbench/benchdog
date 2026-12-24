import { UnsupportedPlanError, combine, negate } from '@benchdog-ts/authz'
import type { Condition, Operand } from '@benchdog-ts/authz'

/** A node of a Cerbos query plan, as the Cerbos client gives it. */
export type PlanNode =
  { operator: string; operands: PlanNode[] } | { name: string } | { value: unknown }

type Scalar = string | number | boolean | null

/** A type test: `type(x) == int || ...` (a number) or `type(x) == list` (a list). */
interface Guard {
  guard: 'number' | 'list'
  x: Operand
}

/** The result of one node: a condition, a guard, a value, a type name or `type(x)`. */
type Out =
  | { condition: Condition }
  | Guard
  | { operand: Operand }
  | { typeName: string }
  | { typeOf: Operand }

const CEL_TYPES = ['int', 'uint', 'double', 'list', 'string', 'bool', 'map', 'null_type']

const unsupported = (what: string) =>
  new UnsupportedPlanError(`Cerbos: the plan has ${what}, which a query plan cannot hold.`)

const isOp = (n: PlanNode): n is { operator: string; operands: PlanNode[] } => 'operator' in n
const isGuard = (x: Out): x is Guard => 'guard' in x
const key = (x: Operand) => JSON.stringify(x)

function variable(name: string): Out {
  if (CEL_TYPES.includes(name)) return { typeName: name }
  const m = /^(?:request\.resource|R)\.(id|attr\.([A-Za-z_][A-Za-z0-9_]*))$/.exec(name)
  if (!m || m[2] === 'bd_has_id') throw unsupported(`the variable ${name}`)
  if (m[1] === 'id') return { operand: { ref: 'resource.id' } }
  if (m[2] === 'bd_tenant') return { operand: { ref: 'resource.tenant' } }
  return { operand: { ref: `resource.attributes.${m[2]}` } }
}

const isScalar = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v)

function value(v: unknown): Out {
  if (isScalar(v)) return { operand: v as Scalar }
  if (Array.isArray(v) && v.every(isScalar)) return { operand: v as Scalar[] }
  throw unsupported(`the value ${JSON.stringify(v)}`)
}

function asCondition(x: Out): Condition {
  if ('condition' in x) return x.condition
  if (isGuard(x)) {
    if (x.guard === 'number') return { or: [{ lt: [x.x, 0] }, { gte: [x.x, 0] }] }
    throw unsupported('a list type test with no `in` next to it')
  }
  if ('operand' in x && typeof x.operand === 'boolean') return x.operand
  throw unsupported('a value where a condition must be')
}

function operandOf(x: Out): Operand {
  if ('operand' in x) return x.operand
  throw unsupported('a condition where a value must be')
}

/** The operands of nested `and` nodes, as one list. */
const conjuncts = (n: PlanNode): PlanNode[] =>
  isOp(n) && n.operator === 'and' ? n.operands.flatMap(conjuncts) : [n]

const COMPARE: Record<string, 'lt' | 'lte' | 'gt' | 'gte'> = {
  lt: 'lt',
  le: 'lte',
  lte: 'lte',
  gt: 'gt',
  ge: 'gte',
  gte: 'gte',
}

/** `has(x) ? x : null` and `bd_has_id == true ? R.id : null` read a missing value as null. */
const readsNull = (test: PlanNode): boolean =>
  isOp(test) &&
  (test.operator === 'has' ||
    (test.operator === 'eq' &&
      'name' in test.operands[0]! &&
      /bd_has_id$/.test(test.operands[0].name)))

/** The result of a conditional value. `out` is the translation of its `then`, so no frame is added. */
function translateIf(reads: boolean, out: Out, otherwise: PlanNode): Out {
  if (reads && 'value' in otherwise && otherwise.value === null && 'operand' in out) return out
  throw unsupported('a conditional value')
}

function translateOr(args: Out[]): Out {
  // `type(x) == int || type(x) == uint || type(x) == double` is one number guard.
  if (args.every(isGuard) && new Set(args.map(g => key(g.x))).size === 1)
    return args.find(g => g.guard === 'number') ?? args[0]!
  return { condition: combine('or', args.map(asCondition)) }
}

function translateEquality(operator: 'eq' | 'ne', [a, b]: [Out, Out]): Out {
  if ('typeOf' in a && 'typeName' in b && operator === 'eq') {
    if (['int', 'uint', 'double'].includes(b.typeName)) return { guard: 'number', x: a.typeOf }
    if (b.typeName === 'list') return { guard: 'list', x: a.typeOf }
  }
  return { condition: { [operator]: [operandOf(a), operandOf(b)] } as Condition }
}

function translateBinary(operator: string, args: Out[]): Out {
  const compare = COMPARE[operator]
  const name = compare ?? (operator === 'in' ? 'in' : undefined)
  if (name === undefined) throw unsupported(`the operator ${operator}`)
  return { condition: { [name]: [operandOf(args[0]!), operandOf(args[1]!)] } as Condition }
}

/** The nodes that are an operator with operands, by the operator. */
function translateOperator(operator: string, args: Out[]): Out {
  switch (operator) {
    case 'or':
      return translateOr(args)
    case 'not':
      return { condition: negate(asCondition(args[0]!)) }
    case 'type':
      return { typeOf: operandOf(args[0]!) }
    case 'eq':
    case 'ne':
      return translateEquality(operator, args as [Out, Out])
    default:
      return translateBinary(operator, args)
  }
}

function translate(node: PlanNode): Out {
  if ('name' in node) return variable(node.name)
  if ('value' in node) return value(node.value)
  if (!isOp(node)) throw unsupported('an unknown node')
  const { operator, operands } = node
  if (operator === 'and') return { condition: andOf(conjuncts(node).map(translate)) }
  if (operator === 'if') {
    // The test is read before the value, and the value is translated in this frame.
    const reads = readsNull(operands[0]!)
    return translateIf(reads, translate(operands[1]!), operands[2]!)
  }
  return translateOperator(operator, operands.map(translate))
}

/**
 * `and`. A guard is dropped when a comparison next to it tests the same value: the comparisons
 * of SPEC 11.3 are false for other types.
 */
function andOf(args: Out[]): Condition {
  const parts = args.filter(a => !isGuard(a)).map(asCondition)
  for (const g of args.filter(isGuard)) {
    const implied = parts.some(p => {
      if (typeof p !== 'object') return false
      const [name, ops] = Object.entries(p)[0] as [string, Operand[]]
      if (g.guard === 'list') return name === 'in' && key(ops[1]!) === key(g.x)
      return ['lt', 'lte', 'gt', 'gte'].includes(name) && ops.some(o => key(o) === key(g.x))
    })
    if (!implied) parts.push(asCondition(g))
  }
  return combine('and', parts)
}

/** Translates the condition of a Cerbos query plan to a SPEC 11.3 condition (SPEC 11.7). */
export function conditionFromPlan(node: PlanNode): Condition {
  return asCondition(translate(node))
}
