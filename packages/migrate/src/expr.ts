/**
 * The expression grammar of a plan. It is closed: literals, columns, operators, CASE, CAST and
 * a fixed list of pure functions. It has no subquery, no statement and no free SQL.
 *
 * The compiler parses each expression and writes the SQL of the store. The text of a plan
 * does not go to the database.
 */

export type Expr =
  | { t: 'num'; v: string }
  | { t: 'str'; v: string }
  | { t: 'null' }
  | { t: 'bool'; v: boolean }
  | { t: 'col'; name: string }
  | { t: 'un'; op: 'NOT' | '-'; e: Expr }
  | { t: 'bin'; op: BinaryOp; l: Expr; r: Expr }
  | { t: 'isnull'; e: Expr; not: boolean }
  | { t: 'in'; e: Expr; list: Expr[]; not: boolean }
  | { t: 'call'; fn: FunctionName; args: Expr[] }
  | { t: 'cast'; e: Expr; type: CastType }
  | { t: 'case'; whens: { when: Expr; then: Expr }[]; else: Expr | null }

export type BinaryOp =
  'OR' | 'AND' | '=' | '<>' | '<' | '<=' | '>' | '>=' | 'LIKE' | '||' | '+' | '-' | '*' | '/' | '%'

/** Each function, with the smallest and the largest number of arguments. */
export const FUNCTIONS = {
  lower: [1, 1],
  upper: [1, 1],
  trim: [1, 1],
  ltrim: [1, 1],
  rtrim: [1, 1],
  length: [1, 1],
  coalesce: [2, 99],
  nullif: [2, 2],
  substr: [2, 3],
  replace: [3, 3],
  split_part: [3, 3],
  round: [1, 2],
  abs: [1, 1],
  floor: [1, 1],
  ceil: [1, 1],
  greatest: [2, 99],
  least: [2, 99],
  left: [2, 2],
  right: [2, 2],
} as const satisfies Record<string, readonly [number, number]>

export type FunctionName = keyof typeof FUNCTIONS

export const CAST_TYPES = [
  'text',
  'integer',
  'bigint',
  'decimal',
  'float',
  'boolean',
  'date',
  'datetime',
  'json',
] as const
export type CastType = (typeof CAST_TYPES)[number]

export type Dialect = 'postgres' | 'mysql' | 'sqlite'

/** An expression that the grammar refuses, or that a store cannot run. */
export class ExprError extends Error {
  constructor(
    readonly code: 'expr_syntax' | 'expr_function' | 'expr_column' | 'expr_unsupported',
    message: string,
  ) {
    super(message)
    this.name = 'ExprError'
  }
}

const KEYWORDS = new Set([
  'NULL',
  'TRUE',
  'FALSE',
  'AND',
  'OR',
  'NOT',
  'IS',
  'IN',
  'LIKE',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'CAST',
  'AS',
])

type Token =
  | { k: 'num' | 'str' | 'ident' | 'op'; v: string; at: number }
  | { k: 'kw'; v: string; at: number }
  | { k: 'end'; v: ''; at: number }

const OPERATORS = [
  '||',
  '<=',
  '>=',
  '<>',
  '!=',
  '=',
  '<',
  '>',
  '+',
  '-',
  '*',
  '/',
  '%',
  '(',
  ')',
  ',',
]

/** One token that a lexer read, and the index after it. */
interface Lexed {
  token: Token
  next: number
}

type Lexer = (text: string, at: number) => Lexed | null

const lexNumber: Lexer = (text, at) => {
  const c = text[at]!
  if (c < '0' || c > '9') return null
  const m = /^\d+(?:\.\d+)?/.exec(text.slice(at))!
  return { token: { k: 'num', v: m[0], at }, next: at + m[0].length }
}

const lexString: Lexer = (text, at) => {
  if (text[at] !== "'") return null
  let v = ''
  let i = at + 1
  for (;;) {
    if (i >= text.length) throw new ExprError('expr_syntax', `a string has no end, at ${at}`)
    const c = text[i]!
    if (c !== "'") {
      v += c
      i++
    } else if (text[i + 1] === "'") {
      v += "'"
      i += 2
    } else {
      return { token: { k: 'str', v, at }, next: i + 1 }
    }
  }
}

const lexWord: Lexer = (text, at) => {
  const ident = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(at))
  if (!ident) return null
  const upper = ident[0].toUpperCase()
  const token: Token = KEYWORDS.has(upper)
    ? { k: 'kw', v: upper, at }
    : { k: 'ident', v: ident[0], at }
  return { token, next: at + ident[0].length }
}

const lexOperator: Lexer = (text, at) => {
  const op = OPERATORS.find(candidate => text.startsWith(candidate, at))
  if (!op) throw new ExprError('expr_syntax', `"${text[at]}" is not in the grammar, at ${at}`)
  return { token: { k: 'op', v: op === '!=' ? '<>' : op, at }, next: at + op.length }
}

const LEXERS: Lexer[] = [lexNumber, lexString, lexWord, lexOperator]

const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r'

function tokens(text: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < text.length) {
    if (isSpace(text[i]!)) {
      i++
      continue
    }
    for (const lexer of LEXERS) {
      const lexed = lexer(text, i)
      if (!lexed) continue
      out.push(lexed.token)
      i = lexed.next
      break
    }
  }
  out.push({ k: 'end', v: '', at: text.length })
  return out
}

const COMPARE = new Set(['=', '<>', '<', '<=', '>', '>='])

class Parser {
  private at = 0
  private depth = 0
  constructor(private readonly list: Token[]) {}

  private get tok(): Token {
    return this.list[this.at]!
  }
  private is(k: Token['k'], v?: string): boolean {
    return this.tok.k === k && (v === undefined || this.tok.v === v)
  }
  private take(k: Token['k'], v?: string): Token {
    if (!this.is(k, v)) {
      const found = this.tok.k === 'end' ? 'the end' : `"${this.tok.v}"`
      throw new ExprError('expr_syntax', `expected ${v ?? k}, found ${found}, at ${this.tok.at}`)
    }
    return this.list[this.at++]!
  }
  private maybe(k: Token['k'], v?: string): boolean {
    if (!this.is(k, v)) return false
    this.at++
    return true
  }

  parse(): Expr {
    const e = this.or()
    this.take('end')
    return e
  }

  private or(): Expr {
    let l = this.and()
    while (this.maybe('kw', 'OR')) l = { t: 'bin', op: 'OR', l, r: this.and() }
    return l
  }
  private and(): Expr {
    let l = this.not()
    while (this.maybe('kw', 'AND')) l = { t: 'bin', op: 'AND', l, r: this.not() }
    return l
  }
  private not(): Expr {
    if (this.maybe('kw', 'NOT')) return { t: 'un', op: 'NOT', e: this.not() }
    return this.comparison()
  }
  private comparison(): Expr {
    const l = this.concat()
    if (this.tok.k === 'op' && COMPARE.has(this.tok.v)) {
      const op = this.take('op').v as BinaryOp
      return { t: 'bin', op, l, r: this.concat() }
    }
    if (this.maybe('kw', 'LIKE')) return { t: 'bin', op: 'LIKE', l, r: this.concat() }
    if (this.maybe('kw', 'IS')) {
      const not = this.maybe('kw', 'NOT')
      this.take('kw', 'NULL')
      return { t: 'isnull', e: l, not }
    }
    const not = this.is('kw', 'NOT') && this.list[this.at + 1]?.v === 'IN'
    if (not) this.at++
    if (this.maybe('kw', 'IN')) {
      this.take('op', '(')
      const list = [this.or()]
      while (this.maybe('op', ',')) list.push(this.or())
      this.take('op', ')')
      return { t: 'in', e: l, list, not }
    }
    return l
  }
  private concat(): Expr {
    let l = this.sum()
    while (this.maybe('op', '||')) l = { t: 'bin', op: '||', l, r: this.sum() }
    return l
  }
  private sum(): Expr {
    let l = this.product()
    while (this.is('op', '+') || this.is('op', '-')) {
      const op = this.take('op').v as BinaryOp
      l = { t: 'bin', op, l, r: this.product() }
    }
    return l
  }
  private product(): Expr {
    let l = this.unary()
    while (this.is('op', '*') || this.is('op', '/') || this.is('op', '%')) {
      const op = this.take('op').v as BinaryOp
      l = { t: 'bin', op, l, r: this.unary() }
    }
    return l
  }
  private unary(): Expr {
    if (this.maybe('op', '-')) return { t: 'un', op: '-', e: this.unary() }
    return this.primary()
  }
  private primary(): Expr {
    if (++this.depth > 64) throw new ExprError('expr_syntax', 'the expression is too deep')
    try {
      return this.primaryInner()
    } finally {
      this.depth--
    }
  }
  private primaryInner(): Expr {
    const tok = this.tok
    const found =
      this.literal(tok) ??
      this.group() ??
      this.cast() ??
      this.caseWhen() ??
      (this.maybe('ident') ? this.nameOrCall(tok) : null)
    if (found) return found
    const text = tok.k === 'end' ? 'the end' : `"${tok.v}"`
    throw new ExprError('expr_syntax', `expected a value, found ${text}, at ${tok.at}`)
  }

  private literal(tok: Token): Expr | null {
    if (this.maybe('num')) return { t: 'num', v: tok.v }
    if (this.maybe('str')) return { t: 'str', v: tok.v }
    if (this.maybe('kw', 'NULL')) return { t: 'null' }
    if (this.maybe('kw', 'TRUE')) return { t: 'bool', v: true }
    if (this.maybe('kw', 'FALSE')) return { t: 'bool', v: false }
    return null
  }

  private group(): Expr | null {
    if (!this.maybe('op', '(')) return null
    const e = this.or()
    this.take('op', ')')
    return e
  }

  private cast(): Expr | null {
    if (!this.maybe('kw', 'CAST')) return null
    this.take('op', '(')
    const e = this.or()
    this.take('kw', 'AS')
    const type = this.take('ident').v.toLowerCase()
    if (!(CAST_TYPES as readonly string[]).includes(type)) {
      throw new ExprError('expr_syntax', `"${type}" is not a type of the grammar`)
    }
    this.take('op', ')')
    return { t: 'cast', e, type: type as CastType }
  }

  private caseWhen(): Expr | null {
    if (!this.maybe('kw', 'CASE')) return null
    const whens: { when: Expr; then: Expr }[] = []
    while (this.maybe('kw', 'WHEN')) {
      const when = this.or()
      this.take('kw', 'THEN')
      whens.push({ when, then: this.or() })
    }
    if (whens.length === 0) throw new ExprError('expr_syntax', 'CASE needs a WHEN')
    const otherwise = this.maybe('kw', 'ELSE') ? this.or() : null
    this.take('kw', 'END')
    return { t: 'case', whens, else: otherwise }
  }

  /** A column, or a call of a function. The name is the token that the parser just took. */
  private nameOrCall(tok: Token): Expr {
    if (!this.maybe('op', '(')) return { t: 'col', name: tok.v }
    const fn = tok.v.toLowerCase()
    if (!Object.hasOwn(FUNCTIONS, fn)) {
      throw new ExprError('expr_function', `"${tok.v}" is not a function of the grammar`)
    }
    const args: Expr[] = []
    if (!this.is('op', ')')) {
      args.push(this.or())
      while (this.maybe('op', ',')) args.push(this.or())
    }
    this.take('op', ')')
    const [min, max] = FUNCTIONS[fn as FunctionName]
    if (args.length < min || args.length > max) {
      throw new ExprError('expr_function', `${fn} does not take ${args.length} arguments`)
    }
    return { t: 'call', fn: fn as FunctionName, args }
  }
}

/** Parses an expression of a plan. It throws an `ExprError` for text that is not in the grammar. */
export function parseExpr(text: string): Expr {
  return new Parser(tokens(text)).parse()
}

/**
 * A step that reads the parts of a node when its turn comes. A step keeps the order of the
 * reads, so a malformed node fails at the same step as in a recursive walk. Only this class
 * is a step: a value of the input is never one, whatever its type.
 */
class Step {
  constructor(readonly parts: () => Todo[]) {}
}

/** The place of a missing item of a list. It has no node, and its text is undefined. */
const HOLE: unique symbol = Symbol('hole')

/** A part of an expression that is not read yet: a node, a step, or the place of a hole. */
type Todo = Expr | Step | typeof HOLE

/** The work stack of a walk may hold this many entries: far above the depth of a real plan. */
const WALK_LIMIT = 1_000_000

const tooDeep = (): RangeError => new RangeError('Maximum call stack size exceeded')

/** The parts of a node, in the order that the columns are read. */
function columnParts(node: Expr): Todo[] {
  switch (node.t) {
    case 'un':
    case 'isnull':
    case 'cast':
      return [node.e]
    case 'bin':
      return [node.l, node.r]
    case 'in':
      return [
        node.e,
        new Step(() => {
          const parts: Todo[] = []
          node.list.forEach(item => parts.push(item))
          return parts
        }),
      ]
    case 'call':
      return [
        new Step(() => {
          const parts: Todo[] = []
          node.args.forEach(arg => parts.push(arg))
          return parts
        }),
      ]
    case 'case':
      return [
        new Step(() => {
          const parts: Todo[] = []
          node.whens.forEach(w => parts.push(new Step(() => [w.when, w.then])))
          return parts
        }),
        new Step(() => (node.else ? [node.else] : [])),
      ]
    default:
      return []
  }
}

/** A part on the stack, with the depth of the node that it belongs to. */
type Entry = [Todo, number]

/**
 * Puts the parts on a stack, so that the first part is the next one to leave it. A hole of a
 * sparse list has no part. The stack stops a cyclic expression with a RangeError.
 */
function pushParts(stack: Entry[], parts: Todo[], depth: number): void {
  if (depth > WALK_LIMIT) throw tooDeep()
  for (let i = parts.length - 1; i >= 0; i--) {
    if (i in parts) stack.push([parts[i]!, depth])
  }
}

/** The names of the columns that an expression reads. It uses no recursion, so depth is free. */
export function exprColumns(e: Expr): string[] {
  const out = new Set<string>()
  const stack: Entry[] = [[e, 0]]
  while (stack.length > 0) {
    const [item, depth] = stack.pop()!
    if (item instanceof Step) {
      pushParts(stack, item.parts(), depth)
      continue
    }
    if (item === HOLE) continue
    if (item.t === 'col') out.add(item.name)
    pushParts(stack, columnParts(item), depth + 1)
  }
  return [...out]
}

const CASTS: Record<Dialect, Record<CastType, string>> = {
  postgres: {
    text: 'text',
    integer: 'integer',
    bigint: 'bigint',
    decimal: 'numeric',
    float: 'double precision',
    boolean: 'boolean',
    date: 'date',
    datetime: 'timestamp',
    json: 'jsonb',
  },
  mysql: {
    text: 'CHAR',
    integer: 'SIGNED',
    bigint: 'SIGNED',
    decimal: 'DECIMAL(65, 30)',
    float: 'DOUBLE',
    boolean: 'UNSIGNED',
    date: 'DATE',
    datetime: 'DATETIME(6)',
    json: 'JSON',
  },
  sqlite: {
    text: 'TEXT',
    integer: 'INTEGER',
    bigint: 'INTEGER',
    decimal: 'NUMERIC',
    float: 'REAL',
    boolean: 'INTEGER',
    date: 'TEXT',
    datetime: 'TEXT',
    json: 'TEXT',
  },
}

/** Quotes a name for the store. A plan name has only letters, digits and `_`. */
export function quoteName(name: string, dialect: Dialect): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new ExprError('expr_column', `"${name}" is not a name`)
  }
  return dialect === 'mysql' ? `\`${name}\`` : `"${name}"`
}

export interface RenderOptions {
  dialect: Dialect
  /** The columns that the expression can read. */
  columns: readonly string[]
  /** A table name or an alias to put before each column. */
  qualifier?: string
  /** True when the driver reads `%` as the start of a parameter (Python DB-API). */
  percentEscape?: boolean
}

type Node<K extends Expr['t']> = Extract<Expr, { t: K }>

function literal(text: string, options: RenderOptions): string {
  let body = text.replaceAll("'", "''")
  if (options.dialect === 'mysql') body = body.replaceAll('\\', '\\\\')
  if (options.percentEscape) body = body.replaceAll('%', '%%')
  return `'${body}'`
}

function writeColumn(node: Node<'col'>, options: RenderOptions): string {
  if (!options.columns.includes(node.name)) {
    throw new ExprError('expr_column', `"${node.name}" is not a column of the expression`)
  }
  const name = quoteName(node.name, options.dialect)
  return options.qualifier ? `${quoteName(options.qualifier, options.dialect)}.${name}` : name
}

function writeBinary(node: Node<'bin'>, [l, r]: string[], options: RenderOptions): string {
  if (node.op === '||' && options.dialect === 'mysql') return `CONCAT(${l}, ${r})`
  if (node.op === '%' && options.percentEscape) return `(${l} %% ${r})`
  return `(${l} ${node.op} ${r})`
}

/**
 * The parts of a CASE are the pairs of `WHEN` and `THEN`, then the `ELSE` when there is one. A
 * hole of the list of pairs has no text.
 */
function writeCase(node: Node<'case'>, done: string[]): string {
  const whens: string[] = []
  let at = 0
  for (let i = 0; i < node.whens.length; i++) {
    if (i in node.whens) {
      whens.push(`WHEN ${done[at]} THEN ${done[at + 1]}`)
      at += 2
    } else {
      whens.push('')
    }
  }
  return `(CASE ${whens.join(' ')}${node.else ? ` ELSE ${done[at]}` : ''} END)`
}

/** The name of a function in a dialect, when it is not the name of the grammar. */
const RENAMES: Partial<Record<FunctionName, Partial<Record<Dialect, string>>>> = {
  length: { mysql: 'CHAR_LENGTH' },
  substr: { mysql: 'SUBSTRING' },
  ceil: { sqlite: 'ceiling' },
  greatest: { sqlite: 'max' },
  least: { sqlite: 'min' },
}

/** The functions that a dialect does not have. */
const MISSING: Partial<Record<FunctionName, (dialect: Dialect) => boolean>> = {
  split_part: dialect => dialect !== 'postgres',
  right: dialect => dialect === 'sqlite',
}

/** The own entry of a table. A key such as `toString` has no entry. */
function own<T>(table: Partial<Record<string, T>> | undefined, key: unknown): T | undefined {
  return table && typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined
}

function writeCall(node: Node<'call'>, args: string[], options: RenderOptions): string {
  const { dialect } = options
  if (own(MISSING, node.fn)?.(dialect)) {
    throw new ExprError('expr_unsupported', `${node.fn} is not available on ${dialect}`)
  }
  if (node.fn === 'left' && dialect === 'sqlite') return `substr(${args[0]}, 1, ${args[1]})`
  const name = own(own(RENAMES, node.fn), dialect)
  return `${name ?? node.fn}(${args.join(', ')})`
}

/** The text of each kind of node, from the text of its parts. */
const WRITERS: {
  [K in Expr['t']]: (node: Node<K>, done: string[], options: RenderOptions) => string
} = {
  num: node => node.v,
  str: (node, _done, options) => literal(node.v, options),
  null: () => 'NULL',
  bool: (node, _done, options) => {
    if (options.dialect === 'sqlite') return node.v ? '1' : '0'
    return node.v ? 'TRUE' : 'FALSE'
  },
  col: (node, _done, options) => writeColumn(node, options),
  un: (node, [e]) => (node.op === 'NOT' ? `(NOT ${e})` : `(-${e})`),
  bin: writeBinary,
  isnull: (node, [e]) => `(${e} IS ${node.not ? 'NOT ' : ''}NULL)`,
  in: (node, [e, ...list]) => `(${e} ${node.not ? 'NOT ' : ''}IN (${list.join(', ')}))`,
  cast: (node, [e], options) => `CAST(${e} AS ${CASTS[options.dialect][node.type]})`,
  case: writeCase,
  call: writeCall,
}

/** A list of parts with a place for each hole: the text of a hole is undefined. */
const withHoles = (items: Expr[]): Todo[] =>
  Array.from({ length: items.length }, (_, i): Todo => (i in items ? items[i]! : HOLE))

/** The parts of a node that make its text, in the order that the text reads them. */
function renderParts(node: Expr): Todo[] {
  switch (node.t) {
    case 'un':
    case 'isnull':
    case 'cast':
      return [node.e]
    case 'bin':
      return [node.l, node.r]
    case 'in':
      return [node.e, new Step(() => withHoles(node.list.map(item => item)))]
    case 'call':
      return [new Step(() => withHoles(node.args.map(arg => arg)))]
    case 'case':
      return [
        new Step(() => node.whens.map(w => new Step(() => [w.when, w.then]))),
        new Step(() => (node.else ? [node.else] : [])),
      ]
    default:
      return []
  }
}

/** A node on the stack of the writer, with the parts that wait and the text of the parts done. */
interface Open {
  node: Expr
  known: boolean
  waiting: Entry[]
  done: string[]
}

/** Opens a node. A node of a kind that is not known has no parts and no text. */
function open(node: Expr): Open {
  const kind: unknown = node.t
  const known = typeof kind === 'string' && Object.hasOwn(WRITERS, kind)
  const waiting: Entry[] = []
  if (known) pushParts(waiting, renderParts(node), 0)
  return { node, known, waiting, done: [] }
}

/** The text of a node, from the text of its parts. The text of an unknown node is undefined. */
function close({ node, known, done }: Open, options: RenderOptions): string {
  if (!known) return undefined as never
  const write = WRITERS[node.t] as (node: Expr, done: string[], options: RenderOptions) => string
  return write(node, done, options)
}

/**
 * Writes the SQL of an expression for a store. Each binary operation has its own
 * parentheses, so the result does not depend on the operator order of the store. It uses no
 * recursion: an expression of any depth has text.
 */
export function renderExpr(e: Expr, options: RenderOptions): string {
  // The options are read first: a call with no options fails here.
  const { dialect } = options
  void dialect
  const stack: Open[] = [open(e)]
  for (;;) {
    const top = stack[stack.length - 1]!
    if (top.waiting.length > 0) {
      readNext(top, stack)
      continue
    }
    const text = close(top, options)
    stack.pop()
    const parent = stack[stack.length - 1]
    if (!parent) return text
    parent.done.push(text)
  }
}

/** Reads the next part of a node: it runs a step, notes a hole, or opens a node. */
function readNext(top: Open, stack: Open[]): void {
  const [next] = top.waiting.pop()!
  if (next instanceof Step) pushParts(top.waiting, next.parts(), 0)
  else if (next === HOLE) top.done.push(undefined as never)
  else stack.push(open(next))
  if (stack.length > WALK_LIMIT) throw tooDeep()
}
