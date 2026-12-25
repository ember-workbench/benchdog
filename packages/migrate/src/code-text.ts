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

/**
 * The strings of a Rails or a Django migration that are SQL: the arguments of a call that runs
 * SQL, the value of a variable with `sql` in its name, and a heredoc with `SQL` in its tag. A
 * comment and each other string can be English text, so they are not in the result.
 */
export function sqlStrings(code: string, language: 'ruby' | 'python'): string[] {
  const ruby = language === 'ruby'
  const out: string[] = []
  /** The depth of the brackets, and the depth at each `(` of a call that runs SQL. */
  let depth = 0
  const calls: number[] = []
  /** The depth of an argument or a value that ends with its line, or -1. */
  let line = -1
  /** The last character that is not a space. */
  let last = ''
  let heredocs: { tag: string; sql: boolean }[] = []
  const inSql = (): boolean => calls.length > 0 || line !== -1

  let i = 0
  while (i < code.length) {
    const char = code[i]!
    const rest = code.slice(i, i + 80)
    const heredoc = ruby && char === '<' ? HEREDOC.exec(rest) : null
    const percent = ruby && !/[\w)\]]/.test(code[i - 1] ?? '') ? PERCENT.exec(rest) : null
    const word = /^[A-Za-z_]\w*/.exec(rest)?.[0]
    if (char === '"' || char === "'" || char === '`') {
      const end = codeStringEnd(code, i)
      if (inSql()) out.push(stringText(code.slice(i, end)))
      i = end
    } else if (percent) {
      const open = i + percent[0].length - 1
      const end = percentEnd(code, open)
      if (inSql()) out.push(code.slice(open + 1, end - 1))
      i = end
    } else if (heredoc) {
      const tag = heredoc[2] ?? heredoc[4] ?? heredoc[5]!
      heredocs.push({ tag, sql: inSql() || /SQL/i.test(tag) })
      i += heredoc[0].length
    } else if (char === '#') {
      const end = code.indexOf('\n', i)
      i = end === -1 ? code.length : end
      continue
    } else if (char === '\n') {
      i++
      for (const { tag, sql } of heredocs) {
        const end = new RegExp(`^[ \\t]*${tag}[ \\t\\r]*$`, 'm').exec(code.slice(i))
        // With no end, it is not a heredoc.
        if (!end) continue
        if (sql) out.push(code.slice(i, i + end.index))
        i += end.index + end[0].length
      }
      heredocs = []
      if (depth <= line && !/[\\,+.(=|&]/.test(last)) line = -1
      continue
    } else if (word !== undefined) {
      const after = code.slice(i + word.length, i + word.length + 200)
      const next = after.trimStart()[0] ?? ''
      if (SQL_CALL.test(word) && next === '(') calls.push(depth)
      else if (ruby && SQL_CALL.test(word) && /^[ \t]+["'`%<[A-Za-z_@:]/.test(after)) line = depth
      else if (/sql/i.test(word) && ASSIGN.test(after)) line = depth
      i += word.length
    } else {
      if (/[([{]/.test(char)) depth++
      else if (/[)\]}]/.test(char)) {
        depth--
        if (depth === calls.at(-1)) calls.pop()
        if (depth < line) line = -1
      } else if (char === ';' && depth <= line) line = -1
      i++
    }
    if (/\S/.test(char)) last = char
  }
  return out
}
