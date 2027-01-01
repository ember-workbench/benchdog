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

/** A token, and the index after it. */
interface Read {
  token: Token
  next: number
}

/** Two quotes are one quote in the string. */
function readString(text: string, at: number): Read {
  let v = ''
  let i = at + 1
  while (i < text.length) {
    if (text[i] !== "'") v += text[i++]
    else if (text[i + 1] === "'") {
      v += "'"
      i += 2
    } else return { token: { k: 'str', v, at }, next: i + 1 }
  }
  throw new ExprError('expr_syntax', `a string has no end, at ${at}`)
}

function readWord(word: string, at: number): Read {
  const upper = word.toUpperCase()
  const token: Token = KEYWORDS.has(upper) ? { k: 'kw', v: upper, at } : { k: 'ident', v: word, at }
  return { token, next: at + word.length }
}

function readOperator(text: string, at: number): Read {
  const op = OPERATORS.find(candidate => text.startsWith(candidate, at))
  if (!op) throw new ExprError('expr_syntax', `"${text[at]}" is not in the grammar, at ${at}`)
  return { token: { k: 'op', v: op === '!=' ? '<>' : op, at }, next: at + op.length }
}

/** The token that starts at `at`. */
function readToken(text: string, at: number): Read {
  if (text[at] === "'") return readString(text, at)
  const rest = text.slice(at)
  const number = /^\d+(?:\.\d+)?/.exec(rest)?.[0]
  if (number) return { token: { k: 'num', v: number, at }, next: at + number.length }
  const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest)?.[0]
  return word ? readWord(word, at) : readOperator(text, at)
}

function tokens(text: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < text.length) {
    if (/[ \t\n\r]/.test(text[i]!)) {
      i++
      continue
    }
    const { token, next } = readToken(text, i)
    out.push(token)
    i = next
  }
  out.push({ k: 'end', v: '', at: text.length })
  return out
}

const COMPARE = new Set(['=', '<>', '<', '<=', '>', '>='])

/** The keywords that are a value. */
const CONSTANTS: Readonly<Record<string, () => Expr>> = {
  NULL: () => ({ t: 'null' }),
  TRUE: () => ({ t: 'bool', v: true }),
  FALSE: () => ({ t: 'bool', v: false }),
}

const foundText = (tok: Token): string => (tok.k === 'end' ? 'the end' : `"${tok.v}"`)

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
      const found = `found ${foundText(this.tok)}, at ${this.tok.at}`
      throw new ExprError('expr_syntax', `expected ${v ?? k}, ${found}`)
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
    return this.membership(l)
  }
  /** `l IN (...)`, `l NOT IN (...)`, or only `l`. */
  private membership(l: Expr): Expr {
    const not = this.is('kw', 'NOT') && this.list[this.at + 1]?.v === 'IN'
    if (not) this.at++
    if (!this.maybe('kw', 'IN')) return l
    this.take('op', '(')
    const list = this.items()
    this.take('op', ')')
    return { t: 'in', e: l, list, not }
  }
  /** One expression or more, with a comma between them. */
  private items(): Expr[] {
    const list = [this.or()]
    while (this.maybe('op', ',')) list.push(this.or())
    return list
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
    const literal = this.literal()
    if (literal) return literal
    if (this.maybe('op', '(')) {
      const e = this.or()
      this.take('op', ')')
      return e
    }
    if (this.maybe('kw', 'CAST')) return this.cast()
    if (this.maybe('kw', 'CASE')) return this.caseWhen()
    const tok = this.tok
    if (this.maybe('ident'))
      return this.maybe('op', '(') ? this.call(tok.v) : { t: 'col', name: tok.v }
    throw new ExprError('expr_syntax', `expected a value, found ${foundText(tok)}, at ${tok.at}`)
  }
  private literal(): Expr | null {
    const { k, v } = this.tok
    if (this.maybe('num')) return { t: 'num', v }
    if (this.maybe('str')) return { t: 'str', v }
    const constant = k === 'kw' ? CONSTANTS[v] : undefined
    if (!constant) return null
    this.at++
    return constant()
  }
  /** The rest of a CAST, after the keyword. */
  private cast(): Expr {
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
  /** The rest of a CASE, after the keyword. */
  private caseWhen(): Expr {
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
  /** The rest of a call, after the `(`. */
  private call(name: string): Expr {
    const fn = name.toLowerCase()
    if (!Object.hasOwn(FUNCTIONS, fn)) {
      throw new ExprError('expr_function', `"${name}" is not a function of the grammar`)
    }
    const args = this.is('op', ')') ? [] : this.items()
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

type Node<T extends Expr['t']> = Extract<Expr, { t: T }>

/** The expressions in each type of expression. A type that is not here has none. */
const CHILDREN: { [T in Expr['t']]?: (node: Node<T>) => readonly Expr[] } = {
  un: node => [node.e],
  isnull: node => [node.e],
  cast: node => [node.e],
  bin: node => [node.l, node.r],
  in: node => [node.e, ...node.list],
  call: node => node.args,
  case: node => [
    ...node.whens.flatMap(({ when, then }) => [when, then]),
    ...(node.else ? [node.else] : []),
  ],
}

/** The names of the columns that an expression reads. */
export function exprColumns(e: Expr): string[] {
  const out = new Set<string>()
  const walk = (node: Expr): void => {
    if (node.t === 'col') out.add(node.name)
    const children = CHILDREN[node.t] as ((node: Expr) => readonly Expr[]) | undefined
    children?.(node).forEach(walk)
  }
  walk(e)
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

/** The functions that have another name in a store. */
const FUNCTION_NAMES: Record<Dialect, Partial<Record<FunctionName, string>>> = {
  postgres: {},
  mysql: { length: 'CHAR_LENGTH', substr: 'SUBSTRING' },
  sqlite: { ceil: 'ceiling', greatest: 'max', least: 'min' },
}

/** The functions that a store does not have. */
const ABSENT_FUNCTIONS: Record<Dialect, readonly FunctionName[]> = {
  postgres: [],
  mysql: ['split_part'],
  sqlite: ['split_part', 'right'],
}

function renderString(text: string, { dialect, percentEscape }: RenderOptions): string {
  let body = text.replaceAll("'", "''")
  if (dialect === 'mysql') body = body.replaceAll('\\', '\\\\')
  if (percentEscape) body = body.replaceAll('%', '%%')
  return `'${body}'`
}

function renderBool(value: boolean, { dialect }: RenderOptions): string {
  if (dialect === 'sqlite') return value ? '1' : '0'
  return value ? 'TRUE' : 'FALSE'
}

function renderColumn(column: string, { dialect, columns, qualifier }: RenderOptions): string {
  if (!columns.includes(column)) {
    throw new ExprError('expr_column', `"${column}" is not a column of the expression`)
  }
  const name = quoteName(column, dialect)
  return qualifier ? `${quoteName(qualifier, dialect)}.${name}` : name
}

function renderBinary({ op, l, r }: Node<'bin'>, options: RenderOptions): string {
  const left = renderExpr(l, options)
  const right = renderExpr(r, options)
  if (op === '||' && options.dialect === 'mysql') return `CONCAT(${left}, ${right})`
  return `(${left} ${op === '%' && options.percentEscape ? '%%' : op} ${right})`
}

function renderCase(node: Node<'case'>, options: RenderOptions): string {
  const go = (e: Expr): string => renderExpr(e, options)
  const whens = node.whens.map(w => `WHEN ${go(w.when)} THEN ${go(w.then)}`).join(' ')
  return `(CASE ${whens}${node.else ? ` ELSE ${go(node.else)}` : ''} END)`
}

function renderCall({ fn, args }: Node<'call'>, options: RenderOptions): string {
  const { dialect } = options
  const values = args.map(arg => renderExpr(arg, options))
  if (ABSENT_FUNCTIONS[dialect].includes(fn)) {
    throw new ExprError('expr_unsupported', `${fn} is not available on ${dialect}`)
  }
  if (fn === 'left' && dialect === 'sqlite') return `substr(${values[0]}, 1, ${values[1]})`
  return `${FUNCTION_NAMES[dialect][fn] ?? fn}(${values.join(', ')})`
}

/** The SQL of each type of expression. */
const RENDER: { [T in Expr['t']]: (node: Node<T>, options: RenderOptions) => string } = {
  num: node => node.v,
  str: (node, options) => renderString(node.v, options),
  null: () => 'NULL',
  bool: (node, options) => renderBool(node.v, options),
  col: (node, options) => renderColumn(node.name, options),
  un: (node, options) => `(${node.op === 'NOT' ? 'NOT ' : '-'}${renderExpr(node.e, options)})`,
  bin: renderBinary,
  isnull: (node, options) => `(${renderExpr(node.e, options)} IS ${node.not ? 'NOT ' : ''}NULL)`,
  in: (node, options) => {
    const e = renderExpr(node.e, options)
    const list = node.list.map(item => renderExpr(item, options)).join(', ')
    return `(${e} ${node.not ? 'NOT ' : ''}IN (${list}))`
  },
  cast: (node, options) =>
    `CAST(${renderExpr(node.e, options)} AS ${CASTS[options.dialect][node.type]})`,
  case: renderCase,
  call: renderCall,
}

/**
 * Writes the SQL of an expression for a store. Each binary operation has its own
 * parentheses, so the result does not depend on the operator order of the store.
 */
export function renderExpr(e: Expr, options: RenderOptions): string {
  const render = RENDER[e.t] as (node: Expr, options: RenderOptions) => string
  return render(e, options)
}
