// The rule editor's model: a Flipper expression (SPEC section 6) as a tree of editable nodes.
// The tree holds the text that the user types. `toExpression` makes the JSON again. An expression
// that the editor cannot show becomes a `Raw` node, which holds its JSON, so no data is lost.
import { tracked } from '@glimmer/tracking'
import type { Expression, FlagSet } from '@benchdog-ts/core'

export const OPERATORS = [
  'Equal',
  'NotEqual',
  'GreaterThan',
  'GreaterThanOrEqualTo',
  'LessThan',
  'LessThanOrEqualTo',
] as const
export type Operator = (typeof OPERATORS)[number]
export type ValueType = 'string' | 'number' | 'boolean'

export const SYMBOLS: Record<Operator, string> = {
  Equal: '=',
  NotEqual: '≠',
  GreaterThan: '>',
  GreaterThanOrEqualTo: '≥',
  LessThan: '<',
  LessThanOrEqualTo: '≤',
}

const FUNCTIONS = new Set([
  ...OPERATORS,
  'All',
  'Any',
  'Property',
  'Boolean',
  'Number',
  'String',
  'Now',
  'Time',
  'PercentageOfActors',
  'Segment',
])

/** JSON that the editor shows as it is. */
export class Raw {
  readonly kind = 'raw'
  @tracked text: string
  constructor(text: string) {
    this.text = text
  }
}

/** `All` or `Any` of the children. */
export class Group {
  readonly kind = 'group'
  @tracked op: 'All' | 'Any'
  @tracked children: Node[]
  constructor(op: 'All' | 'Any', children: Node[]) {
    this.op = op
    this.children = children
  }
}

/** An actor property compared with a value: `{"Equal": [{"Property": "plan"}, "pro"]}`. */
export class Condition {
  readonly kind = 'condition'
  @tracked property: string
  @tracked operator: Operator
  @tracked type: ValueType
  @tracked value: string
  constructor(property: string, operator: Operator, type: ValueType, value: string) {
    this.property = property
    this.operator = operator
    this.type = type
    this.value = value
  }
}

/** `{"Segment": "beta"}`. */
export class SegmentRef {
  readonly kind = 'segment'
  @tracked name: string
  constructor(name: string) {
    this.name = name
  }
}

/** `{"PercentageOfActors": [{"Property": "flipper_id"}, 25]}`. */
export class Percentage {
  readonly kind = 'percentage'
  @tracked property: string
  @tracked percentage: string
  constructor(property: string, percentage: string) {
    this.property = property
    this.percentage = percentage
  }
}

/** The evaluation time compared with a time: `{"LessThan": [{"Now": []}, {"Time": "…"}]}`. */
export class TimeCondition {
  readonly kind = 'time'
  @tracked operator: Operator
  @tracked at: string
  constructor(operator: Operator, at: string) {
    this.operator = operator
    this.at = at
  }
}

export type Node = Raw | Group | Condition | SegmentRef | Percentage | TimeCondition

type Call = [string, unknown]

/** The function name and argument of a call, or `null` if the value is not one call. */
function call(e: unknown): Call | null {
  if (e === null || typeof e !== 'object' || Array.isArray(e)) return null
  const entries = Object.entries(e)
  return entries.length === 1 ? entries[0]! : null
}

/** The property name of `{"Property": "name"}`. Other forms give `null`. */
function property(e: unknown): string | null {
  const c = call(e)
  return c && c[0] === 'Property' && typeof c[1] === 'string' ? c[1] : null
}

const isOperator = (fn: string): fn is Operator => (OPERATORS as readonly string[]).includes(fn)
const isNow = (e: unknown) => {
  const c = call(e)
  return c !== null && c[0] === 'Now' && Array.isArray(c[1]) && c[1].length === 0
}

/**
 * The editor tree for an expression. Only the exact forms that `toExpression` writes are visual.
 * A condition that `problems` refuses (a stored `{"Segment": ""}`, for example) stays JSON, so it
 * does not stop a save of the other parts. An empty group stays visual: a writer must refuse it.
 */
export function fromExpression(expression: Expression): Node {
  const node = visual(expression)
  return node.kind !== 'group' && problems(node).length
    ? new Raw(JSON.stringify(expression, null, 2))
    : node
}

const raw = (expression: Expression) => new Raw(JSON.stringify(expression, null, 2))

const isGroup = (fn: string): fn is 'All' | 'Any' => fn === 'All' || fn === 'Any'

function visual(expression: Expression): Node {
  const c = call(expression)
  if (!c) return raw(expression)
  const [fn, args] = c
  if (isGroup(fn) && Array.isArray(args))
    return new Group(
      fn,
      args.map(a => fromExpression(a as Expression)),
    )
  return segment(c) ?? compared(c) ?? raw(expression)
}

const segment = ([fn, args]: Call): Node | null =>
  fn === 'Segment' && typeof args === 'string' ? new SegmentRef(args) : null

/** The forms with a left side and a right side. */
function compared([fn, args]: Call): Node | null {
  if (!Array.isArray(args) || args.length !== 2) return null
  const [left, right] = args as unknown[]
  if (isOperator(fn)) return condition(fn, left, right) ?? timeCondition(fn, left, right)
  const name = property(left)
  return fn === 'PercentageOfActors' && name !== null && typeof right === 'number'
    ? new Percentage(name, String(right))
    : null
}

function condition(fn: Operator, left: unknown, right: unknown): Node | null {
  const name = property(left)
  if (name === null) return null
  const type = typeof right
  return type === 'string' || type === 'number' || type === 'boolean'
    ? new Condition(name, fn, type, String(right))
    : null
}

function timeCondition(fn: Operator, left: unknown, right: unknown): Node | null {
  const time = call(right)
  return isNow(left) && time?.[0] === 'Time' && typeof time[1] === 'string'
    ? new TimeCondition(fn, time[1])
    : null
}

const number = (text: string): number | null =>
  text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : null

/** The value of a condition, in its type. */
function valueOf(node: Condition): string | number | boolean | null {
  if (node.type === 'number') return number(node.value)
  return node.type === 'boolean' ? node.value === 'true' : node.value
}

/** The JSON of a tree. Call `problems` first: text that is not valid gives `null` in its place. */
export function toExpression(node: Node): Expression {
  switch (node.kind) {
    case 'raw':
      return parse(node.text)
    case 'group':
      return { [node.op]: node.children.map(toExpression) }
    case 'condition':
      return { [node.operator]: [{ Property: node.property }, valueOf(node)] }
    case 'segment':
      return { Segment: node.name }
    case 'percentage':
      return { PercentageOfActors: [{ Property: node.property }, number(node.percentage)] }
    case 'time':
      return { [node.operator]: [{ Now: [] }, { Time: node.at }] }
  }
}

function parse(text: string): Expression {
  try {
    return JSON.parse(text) as Expression
  } catch {
    return null
  }
}

/** The JSON text as an expression, or the reason that it is not one. */
export function readJson(text: string): { expression: Expression } | { error: string } {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { error: 'The JSON is not valid.' }
  }
  const error = checkExpression(value)
  return error ? { error } : { expression: value as Expression }
}

/** The first schema error in a value (`spec/schema/flag.schema.json`, `$defs/expression`). */
export function checkExpression(value: unknown): string | null {
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return null
  if (typeof value !== 'object' || Array.isArray(value))
    return 'An expression is a value or a function call.'
  const c = call(value)
  if (!c) return 'A function call is an object with one key.'
  const error = checkCall(c)
  if (error) return error
  for (const arg of argsOf(c)) {
    const problem = checkExpression(arg)
    if (problem) return problem
  }
  return null
}

const argsOf = ([, args]: Call): unknown[] => (Array.isArray(args) ? args : [args])

/** The error of the call itself, with no look at its arguments. */
function checkCall(c: Call): string | null {
  const [fn] = c
  if (!FUNCTIONS.has(fn)) return `Unknown function "${fn}".`
  return isGroup(fn) && argsOf(c).length === 0 ? `"${fn}" needs at least one argument.` : null
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

const NO_PROPERTY = 'Each condition needs a property name.'

/** The problems of one node, with no look at its children. */
function ownProblems(n: Node): string[] {
  switch (n.kind) {
    case 'raw': {
      const read = readJson(n.text)
      return 'error' in read ? [read.error] : []
    }
    case 'group':
      return n.children.length === 0 ? ['A group needs at least one condition.'] : []
    case 'segment':
      return n.name ? [] : ['Pick a segment.']
    case 'time':
      return TIME.test(n.at.trim()) && !Number.isNaN(Date.parse(n.at))
        ? []
        : ['Use a time like 2027-01-01T00:00:00Z.']
    default:
      return propertyProblems(n)
  }
}

/** The problems of a node that reads a property. */
function propertyProblems(n: Condition | Percentage): string[] {
  const found = n.property.trim() ? [] : [NO_PROPERTY]
  if (n.kind === 'percentage') {
    const pct = number(n.percentage)
    return pct === null || pct < 0 || pct > 100
      ? [...found, 'A percentage is a number from 0 to 100.']
      : found
  }
  return n.type === 'number' && number(n.value) === null
    ? [...found, `"${n.value.trim()}" is not a number.`]
    : found
}

/** What a writer must refuse in a tree (SPEC 6.2), in words for the user. */
export function problems(node: Node | null): string[] {
  const found = new Set<string>()
  const walk = (n: Node) => {
    for (const problem of ownProblems(n)) found.add(problem)
    if (n.kind === 'group') n.children.forEach(walk)
  }
  if (node) walk(node)
  return [...found]
}

const describeCondition = (node: Condition): string =>
  `${node.property} ${SYMBOLS[node.operator]} ${
    node.type === 'string' ? JSON.stringify(node.value) : node.value
  }`

/** A short text for a tree, for lists: `plan = "pro" and seats ≥ 3`. */
export function describe(node: Node): string {
  const inner = (n: Node): string =>
    n.kind === 'group' && n.children.length > 1 ? `(${describe(n)})` : describe(n)
  switch (node.kind) {
    case 'raw':
      return 'a JSON expression'
    case 'group':
      return node.children.map(inner).join(node.op === 'All' ? ' and ' : ' or ')
    case 'condition':
      return describeCondition(node)
    case 'segment':
      return `in segment ${node.name}`
    case 'percentage':
      return `${node.percentage}% of ${node.property}`
    case 'time':
      return `now ${SYMBOLS[node.operator]} ${node.at}`
  }
}

const ACTOR_ID = 'flipper_id'

/**
 * The expression of an actor list: `Any` of one `Equal` on `flipper_id` for each id. The property
 * `flipper_id` is always the actor id (SPEC 6), so each core evaluates the list with no change.
 */
export function actorListExpression(ids: string[]): Expression {
  return { Any: [...new Set(ids)].map(id => ({ Equal: [{ Property: ACTOR_ID }, id] })) }
}

/** The ids of an actor list. An expression that does not have exactly that form gives `null`. */
export function actorListOf(expression: Expression | undefined): string[] | null {
  const c = call(expression)
  if (!c || c[0] !== 'Any' || !Array.isArray(c[1]) || c[1].length === 0) return null
  const ids: string[] = []
  for (const child of c[1] as unknown[]) {
    const id = actorIdOf(child)
    if (id === null) return null
    ids.push(id)
  }
  return [...new Set(ids)]
}

/** The id of `{"Equal": [{"Property": "flipper_id"}, id]}`. Other forms give `null`. */
function actorIdOf(e: unknown): string | null {
  const equal = call(e)
  const args = equal?.[0] === 'Equal' && Array.isArray(equal[1]) ? (equal[1] as unknown[]) : []
  if (args.length !== 2 || property(args[0]) !== ACTOR_ID) return null
  return typeof args[1] === 'string' ? args[1] : null
}

/** Is the tree empty, or does it hold only conditions with no text? Such a tree can become a list. */
export function isBlank(node: Node | null): boolean {
  if (!node) return true
  if (node.kind === 'group') return node.children.every(isBlank)
  return node.kind === 'condition' && !node.property.trim() && !node.value.trim()
}

/** Does the expression call `Segment` with this name? The admin API uses the same test. */
function uses(e: Expression | undefined, name: string): boolean {
  const c = call(e)
  if (!c) return false
  const args = Array.isArray(c[1]) ? c[1] : [c[1]]
  return (c[0] === 'Segment' && args[0] === name) || args.some(a => uses(a as Expression, name))
}

/** The flags and the other segments that use a segment. The admin API refuses to delete it (`409`). */
export function segmentUsers(set: FlagSet, name: string): { flags: string[]; segments: string[] } {
  const flags = Object.values(set.flags)
    .filter(flag =>
      [
        flag.gates?.expression,
        ...(flag.rules ?? []).map(r => r.expression),
        ...(flag.schedule ?? []).map(s => s.set.gates?.expression),
      ].some(e => uses(e, name)),
    )
    .map(flag => flag.key)
  const segments = Object.entries(set.segments ?? {})
    .filter(([other, e]) => other !== name && uses(e, name))
    .map(([other]) => other)
  return { flags, segments }
}
