/** The index after the string of Ruby, Python or TypeScript that starts at `at`. */
export function codeStringEnd(text: string, at: number): number {
  const triple = text.slice(at, at + 3)
  if (triple === '"""' || triple === "'''") {
    const end = text.indexOf(triple, at + 3)
    return end === -1 ? text.length : end + 3
  }
  let i = at + 1
  while (i < text.length && text[i] !== text[at]) i += text[i] === '\\' ? 2 : 1
  return i + 1
}

/** A call whose argument is SQL: `execute` and `exec_query` of Rails, `RunSQL` of Django. */
const SQL_CALL = /^(?:RunSQL|execute\w*|exec_\w+)$/
/** The `=` after a variable, for example `sql = `, `SQL: str = ` and `sql ||= `. */
const ASSIGN = /^[ \t]*(?::[^=\n]+)?(?:\|\||\+)?=(?![=~>])/
const HEREDOC = /^<<(?:[~-](["']?)(\w+)\1|(["'])([A-Z]\w*)\3|([A-Z]\w*))/
const PERCENT = /^%[qQ]?([({[<|!/])/
const CLOSES: Record<string, string> = { '(': ')', '{': '}', '[': ']', '<': '>' }

/** The index after a string of Ruby such as `%q(...)`. Its brackets can have brackets in them. */
function percentEnd(text: string, open: number): number {
  const start = text[open]!
  const close = CLOSES[start] ?? start
  let depth = 1
  let i = open + 1
  while (i < text.length && depth > 0) {
    if (text[i] === '\\') i++
    else if (text[i] === close) depth--
    else if (text[i] === start) depth++
    i++
  }
  return i
}

/** The text of a string of Ruby or Python, with a space for `\n` and the characters like it. */
function stringText(literal: string): string {
  const quotes = /^(?:"""|''')/.test(literal) ? 3 : 1
  return literal
    .slice(quotes, -quotes)
    .replace(/\\[nrt\n]/g, ' ')
    .replace(/\\(.)/g, '$1')
}

/** Reads the code of a migration one time, and keeps the strings that are SQL. */
class SqlStringReader {
  readonly found: string[] = []
  private i = 0
  /** The depth of the brackets, and the depth at each `(` of a call that runs SQL. */
  private depth = 0
  private readonly calls: number[] = []
  /** The depth of an argument or a value that ends with its line, or -1. */
  private line = -1
  /** The last character that is not a space. */
  private last = ''
  /** The heredocs that start after this line. */
  private heredocs: { tag: string; sql: boolean }[] = []

  constructor(
    private readonly code: string,
    private readonly ruby: boolean,
  ) {}

  read(): string[] {
    while (this.i < this.code.length) this.step()
    return this.found
  }

  private get inSql(): boolean {
    return this.calls.length > 0 || this.line !== -1
  }

  /** The next characters: enough for a tag or a name. */
  private get rest(): string {
    return this.code.slice(this.i, this.i + 80)
  }

  private keep(text: string): void {
    if (this.inSql) this.found.push(text)
  }

  private step(): void {
    const char = this.code[this.i]!
    if (char === '#') this.comment()
    else if (char === '\n') this.newLine()
    else {
      this.token(char)
      if (/\S/.test(char)) this.last = char
    }
  }

  private token(char: string): void {
    if (/["'`]/.test(char)) this.quoted()
    else if (!this.percentString() && !this.heredocTag() && !this.word()) this.mark(char)
  }

  private comment(): void {
    const end = this.code.indexOf('\n', this.i)
    this.i = end === -1 ? this.code.length : end
  }

  private quoted(): void {
    const end = codeStringEnd(this.code, this.i)
    this.keep(stringText(this.code.slice(this.i, end)))
    this.i = end
  }

  /** A string such as `%q(...)`. After a value, the `%` is an operator. */
  private percentString(): boolean {
    const afterValue = /[\w)\]]/.test(this.code[this.i - 1] ?? '')
    const start = this.ruby && !afterValue ? PERCENT.exec(this.rest)?.[0] : undefined
    if (start === undefined) return false
    const open = this.i + start.length - 1
    const end = percentEnd(this.code, open)
    this.keep(this.code.slice(open + 1, end - 1))
    this.i = end
    return true
  }

  private heredocTag(): boolean {
    const found = this.ruby ? HEREDOC.exec(this.rest) : null
    if (!found) return false
    const tag = found[2] ?? found[4] ?? found[5]!
    this.heredocs.push({ tag, sql: this.inSql || /SQL/i.test(tag) })
    this.i += found[0].length
    return true
  }

  /** The end of a line: the text of its heredocs comes next. */
  private newLine(): void {
    this.i++
    for (const { tag, sql } of this.heredocs) {
      const text = this.code.slice(this.i)
      const end = new RegExp(`^[ \\t]*${tag}[ \\t\\r]*$`, 'm').exec(text)
      // With no end, it is not a heredoc.
      if (!end) continue
      if (sql) this.found.push(text.slice(0, end.index))
      this.i += end.index + end[0].length
    }
    this.heredocs = []
    if (this.depth <= this.line && !/[\\,+.(=|&]/.test(this.last)) this.line = -1
  }

  /** A name: it can start a call or a variable whose value is SQL. */
  private word(): boolean {
    const word = /^[A-Za-z_]\w*/.exec(this.rest)?.[0]
    if (word === undefined) return false
    this.i += word.length
    const after = this.code.slice(this.i, this.i + 200)
    if (SQL_CALL.test(word) && after.trimStart().startsWith('(')) this.calls.push(this.depth)
    else if (this.startsValue(word, after)) this.line = this.depth
    return true
  }

  /** True for a call of Ruby with no parentheses, and for the name of a variable. */
  private startsValue(word: string, after: string): boolean {
    if (this.ruby && SQL_CALL.test(word) && /^[ \t]+["'`%<[A-Za-z_@:]/.test(after)) return true
    return /sql/i.test(word) && ASSIGN.test(after)
  }

  private mark(char: string): void {
    if (/[([{]/.test(char)) this.depth++
    else if (/[)\]}]/.test(char)) this.close()
    else if (char === ';' && this.depth <= this.line) this.line = -1
    this.i++
  }

  private close(): void {
    this.depth--
    if (this.depth === this.calls.at(-1)) this.calls.pop()
    if (this.depth < this.line) this.line = -1
  }
}

/**
 * The strings of a Rails or a Django migration that are SQL: the arguments of a call that runs
 * SQL, the value of a variable with `sql` in its name, and a heredoc with `SQL` in its tag. A
 * comment and each other string can be English text, so they are not in the result.
 */
export function sqlStrings(code: string, language: 'ruby' | 'python'): string[] {
  return new SqlStringReader(code, language === 'ruby').read()
}
