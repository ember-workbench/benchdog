import { UnsupportedPlanError, combine, negate } from '@benchdog-ts/authz'
import type { Condition, Operand } from '@benchdog-ts/authz'

/** A term of the OPA AST, as the Compile API gives it. */
export interface Term {
  type: string
  value: unknown
}

export interface Expr {
  index: number
  negated?: boolean
  terms: Term | Term[]
}

export interface SupportRule {
  head: { name: string; value?: Term }
  body: Expr[]
}

/** The response of `POST /v1/compile`. */
export interface CompileResult {
  result: {
    queries?: Expr[][]
    support?: { package: { path: Term[] }; rules: SupportRule[] }[]
  }
}

type Scalar = string | number | boolean | null
type Value = Operand | { var: string }

const unsupported = (what: string) =>
  new UnsupportedPlanError(`OPA: the plan has ${what}, which a query plan cannot hold.`)

const refParts = (t: Term): string[] | undefined =>
  t.type === 'ref' ? (t.value as Term[]).map(p => String(p.value)) : undefined

const opName = (t: Term) => refParts(t)?.join('.') ?? ''

const isVar = (x: Value): x is { var: string } =>
  typeof x === 'object' && x !== null && !Array.isArray(x) && 'var' in x

/** `input.resource...` as a reference of SPEC 11.3. */
function resourceRef(parts: string[]): Operand {
  const [input, resource, ...rest] = parts
  const path = rest.join('.')
  if (input === 'input' && resource === 'resource' && /^(id|tenant|attributes\.[^.]+)$/.test(path))
    return { ref: `resource.${path}` }
  throw unsupported(`the reference ${parts.join('.')}`)
}

function scalar(t: Term): Scalar | undefined {
  if (t.type === 'null') return null
  if (t.type === 'string' || t.type === 'number' || t.type === 'boolean') return t.value as Scalar
  return undefined
}

type Support = Map<string, SupportRule[]>
type ValueOf = (t: Term) => Value
type Guard = { op: string; x: Value }

/** The rules of the support modules, by their full name. */
function supportRules(compiled: CompileResult): Support {
  const support: Support = new Map()
  for (const mod of compiled.result.support ?? []) {
    const pkg = mod.package.path.map(p => String(p.value)).join('.')
    for (const rule of mod.rules) {
      const name = `${pkg}.${rule.head.name}`
      support.set(name, [...(support.get(name) ?? []), rule])
    }
  }
  return support
}

const literalList = (t: Term): Scalar[] => {
  const items = (t.value as Term[]).map(scalar)
  if (items.every(x => x !== undefined)) return items as Scalar[]
  throw unsupported('a list that is not of literals')
}

/** `object.get(input.resource..., "key", null)` as a reference, else undefined. */
function objectGetRef(t: Term): Operand | undefined {
  const [f, obj, key, dflt] = t.value as Term[]
  const parts = refParts(obj!)
  if (opName(f!) === 'object.get' && parts && scalar(dflt!) === null && key!.type === 'string')
    return resourceRef([...parts, String(key!.value)])
  return undefined
}

function termValue(t: Term, bound: Map<string, Value>): Value {
  const s = scalar(t)
  if (s !== undefined) return s
  if (t.type === 'var') return bound.get(String(t.value)) ?? { var: String(t.value) }
  if (t.type === 'array') return literalList(t)
  if (t.type === 'ref') return resourceRef(refParts(t)!)
  const ref = t.type === 'call' ? objectGetRef(t) : undefined
  if (ref) return ref
  throw unsupported(`the term ${JSON.stringify(t)}`)
}

/** The two terms that an expression makes equal (`x = term`, or a call with an output). */
function bindingPair(e: Expr): readonly [Term, Term] | undefined {
  if (!Array.isArray(e.terms) || e.negated) return undefined
  const [f, ...args] = e.terms
  const name = opName(f!)
  if (name === 'object.get' && args.length === 4)
    return [args[3]!, { type: 'call', value: [f!, ...args.slice(0, 3)] }]
  if (['eq', 'equal', 'assign'].includes(name) && args.length === 2) return [args[0]!, args[1]!]
  return undefined
}

/** The variables that an expression binds. Returns the expressions that bind. */
function bindVariables(exprs: Expr[], bound: Map<string, Value>, value: ValueOf): Set<Expr> {
  const binders = new Set<Expr>()
  for (const e of exprs) {
    const out = bindingPair(e)
    if (!out) continue
    for (const [x, y] of [out, [out[1], out[0]] as const])
      if (x.type === 'var' && y.type !== 'var' && !bound.has(String(x.value))) {
        bound.set(String(x.value), value(y))
        binders.add(e)
      }
  }
  return binders
}

/** A number guard that is true for each number and false for other types (SPEC 11.3). */
const anyNumber = (x: Operand): Condition => ({ or: [{ lt: [x, 0] }, { gte: [x, 0] }] })

/** True when a comparison on the same value is in the body, so the guard is not needed. */
function guardKept(g: Guard, parts: Condition[]): boolean {
  const key = JSON.stringify(g.x)
  return parts.some(p => {
    const [name, args] = Object.entries(p as object)[0] ?? []
    if (!Array.isArray(args)) return false
    if (g.op === 'is_array') return name === 'in' && JSON.stringify(args[1]) === key
    return ['lt', 'lte', 'gt', 'gte'].includes(name!) && args.some(a => JSON.stringify(a) === key)
  })
}

/** A type guard is not needed when a comparison on the same value is in the body: the
 * comparisons of SPEC 11.3 are false for other types. */
function addGuards(guards: Guard[], parts: Condition[]): void {
  for (const g of guards) {
    if (guardKept(g, parts)) continue
    if (g.op !== 'is_number' || isVar(g.x)) throw unsupported(`a type test (${g.op})`)
    parts.push(anyNumber(g.x))
  }
}

function body(exprs: Expr[], support: Support): Condition {
  const bound = new Map<string, Value>()
  const value: ValueOf = t => termValue(t, bound)
  const binders = bindVariables(exprs, bound, value)
  const guards: Guard[] = []
  const parts: Condition[] = []
  for (const e of exprs) {
    if (binders.has(e)) continue
    const c = expr(e, { support, value, guards })
    if (c !== undefined) parts.push(e.negated ? negate(c) : c)
  }
  addGuards(guards, parts)
  return combine('and', parts)
}

function bodies(list: Expr[][], support: Support): Condition {
  return combine(
    'or',
    list.map(b => body(b, support)),
  )
}

interface ExprContext {
  support: Support
  value: ValueOf
  guards: Guard[]
}

/** The operators with two operands, by the name of their built-in. */
const BINARY = new Map([
  ['neq', 'ne'],
  ['lt', 'lt'],
  ['lte', 'lte'],
  ['gt', 'gt'],
  ['gte', 'gte'],
  ['internal.member_2', 'in'],
])

function operands(args: Term[], value: ValueOf): [Operand, Operand] {
  const [a, b] = args.slice(0, 2).map(value)
  if (isVar(a!) || isVar(b!)) throw unsupported('a free variable')
  return [a!, b!]
}

function equality(args: Term[], value: ValueOf): Condition | undefined {
  const [a, b] = args.map(value)
  if (isVar(a!) || isVar(b!)) return undefined
  return { eq: [a!, b!] }
}

function objectGetEquality(f: Term, args: Term[], value: ValueOf): Condition | undefined {
  const out = value(args[3]!)
  if (isVar(out)) return undefined
  return { eq: [value({ type: 'call', value: [f, ...args.slice(0, 3)] }) as Operand, out] }
}

function typeTest(e: Expr, name: string, args: Term[], ctx: ExprContext): Condition | undefined {
  const x = ctx.value(args[0]!)
  if (!e.negated) {
    ctx.guards.push({ op: name, x })
    return undefined
  }
  if (name === 'is_number' && !isVar(x)) return anyNumber(x)
  throw unsupported(`a type test (${name})`)
}

function call(e: Expr, f: Term, args: Term[], ctx: ExprContext): Condition | undefined {
  const name = opName(f)
  const binary = BINARY.get(name)
  if (binary) return { [binary]: operands(args, ctx.value) } as Condition
  if (name === 'object.get') return objectGetEquality(f, args, ctx.value)
  if (['eq', 'equal', 'assign'].includes(name)) return equality(args, ctx.value)
  if (name === 'is_number' || name === 'is_array') return typeTest(e, name, args, ctx)
  throw unsupported(`the built-in ${name}`)
}

function expr(e: Expr, ctx: ExprContext): Condition | undefined {
  if (Array.isArray(e.terms)) {
    const [f, ...args] = e.terms
    return call(e, f!, args, ctx)
  }
  const t = e.terms
  if (t.type === 'boolean') return t.value as boolean
  const rules = ctx.support.get(refParts(t)?.join('.') ?? '')
  if (!rules) throw unsupported(`the term ${JSON.stringify(t)}`)
  return bodies(
    rules.map(r => r.body),
    ctx.support,
  )
}

/** Translates the result of a partial evaluation (unknown `input.resource`) to a condition. */
export function conditionFromCompile(compiled: CompileResult): Condition {
  return bodies(compiled.result.queries ?? [], supportRules(compiled))
}
