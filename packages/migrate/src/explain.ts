/**
 * The explainer of Benchdog Migrate. It reads one SQL statement, or the text of a migration
 * file, and gives a typed record for each statement: the locks, the table rewrite, the way
 * back, the risk for the data and the compatibility with the code of the last release (N-1).
 *
 * It is static and deterministic: it reads the text only. Each field says where its value
 * comes from:
 *
 * - `rule`: a named rule of this file. The rule has the fact of the database engine.
 * - `lint`: a rule of `lintMigration`.
 * - `trace`: a value that `shadow_apply` measured on a database. This file does not make one.
 *
 * `unknown` is a valid answer. The explainer does not guess: a statement that it cannot read,
 * and a fact that depends on what the text does not show, are `unknown`.
 */
import type { Dialect } from './expr.js'
import { lintMigration } from './lint.js'
import { codeStringEnd } from './code-text.js'
import { STATEMENT_BREAK } from './compiler/sql.js'

export type ExplainSource = 'rule' | 'lint' | 'trace'

/** A value that the explainer does not know. */
export type Unknown = 'unknown'

export type StatementKind =
  | 'add_column'
  | 'drop_column'
  | 'rename_column'
  | 'rename_table'
  | 'alter_column_type'
  | 'modify_column'
  | 'set_not_null'
  | 'drop_not_null'
  | 'set_default'
  | 'drop_default'
  | 'add_constraint'
  | 'validate_constraint'
  | 'drop_constraint'
  | 'alter_table'
  | 'create_table'
  | 'drop_table'
  | 'truncate'
  | 'create_index'
  | 'drop_index'
  | 'create_trigger'
  | 'drop_trigger'
  | 'create_function'
  | 'drop_function'
  | 'insert'
  | 'update'
  | 'delete'
  | 'select'
  | 'do_block'
  | 'ledger_guard'
  | 'ledger_update'
  | 'transaction'
  | 'unknown'

export interface ExplainLocks {
  /**
   * PostgreSQL: the name of the strongest table lock, for example `ACCESS EXCLUSIVE`. `none`
   * when the statement locks no table that is there. `unknown` when the explainer has no rule.
   */
  level: string
  /** True when a plain SELECT on the table waits for the statement. */
  blocksReads: boolean | Unknown
  /** True when an INSERT, UPDATE or DELETE on the table waits for the statement. */
  blocksWrites: boolean | Unknown
  /** The table of the lock, when it is not the table of the statement. */
  table?: string
  why: string
  source: ExplainSource
  rule: string
}

export interface ExplainFact<T> {
  value: T
  why: string
  source: ExplainSource
  rule: string
}

export interface ExplainFinding {
  code: string
  severity: 'info' | 'warning' | 'error'
  message: string
  source: ExplainSource
  /** The name of the rule of the explainer, or the code of the lint rule. */
  rule: string
  /** A measured value. Only a `trace` finding has it. */
  value?: number | string | boolean
}

/** The explanation of one statement. */
export interface Explanation {
  /** The statement as it is in the input. */
  statement: string
  /** The SQL that the explainer read, when the statement is a call of a migrator DSL. */
  sql?: string
  kind: StatementKind
  table?: string
  locks: ExplainLocks
  /** True when the engine writes each row of the table again. */
  rewrite: ExplainFact<boolean | Unknown>
  /**
   * True when a down step can put the schema back, and no data from before the statement is
   * lost. An object with no data (an index, a trigger, a constraint) can be made again.
   */
  reversible: ExplainFact<boolean | Unknown>
  dataLoss: {
    risk: 'none' | 'low' | 'high' | Unknown
    why: string
    source: ExplainSource
    rule: string
  }
  /** True when the code of the last release (N-1) works while and after the statement runs. */
  nMinusOne: { compatible: boolean | Unknown; why: string; source: ExplainSource; rule: string }
  findings: ExplainFinding[]
}

export type ExplainFormat = 'statements' | 'sql' | 'rails' | 'django' | 'kysely' | 'alembic'

export interface MigrationExplanation {
  dialect: Dialect
  /** How the explainer read the input. */
  format: ExplainFormat
  statements: Explanation[]
  /** The findings of the file: the rules of `lintMigration`, for Rails and Django. */
  findings: ExplainFinding[]
}

export interface ExplainOptions {
  dialect: Dialect
}

export interface ExplainMigrationOptions extends ExplainOptions {
  /** The migrator of the file. The default comes from the text of the file. */
  migrator?: 'rails' | 'django' | 'kysely' | 'alembic' | 'sql' | 'prisma' | 'drizzle'
}

/* ------------------------------------------------------------------------------------------
 * The text of a statement
 * ---------------------------------------------------------------------------------------- */

const ID = '(?:"(?:[^"]|"")+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)'
const NAME = `${ID}(?:\\s*\\.\\s*${ID})*`

/** The last part of a name, with no quotes: `"public"."users"` gives `users`. */
function bare(name: string): string {
  const parts = name.match(new RegExp(ID, 'g')) ?? [name]
  const last = parts[parts.length - 1]!
  if (/^["`[]/.test(last)) return last.slice(1, -1).replaceAll('""', '"')
  return last.toLowerCase()
}

/** The start of a dollar-quoted body: `$$` or `$tag$`. */
const DOLLAR = /^\$(?:[A-Za-z_]\w*)?\$/

/** True when a backslash in the string that starts at `at` takes the next character. */
const hasEscapes = (sql: string, at: number, dialect?: Dialect): boolean =>
  dialect === 'mysql' ||
  (sql[at] === "'" && /(?:^|[^\w$])E$/i.test(sql.slice(Math.max(0, at - 2), at)))

/**
 * The index after the string that starts at `at`, or -1 when the string has no end. Two quotes
 * are one quote in the string. In MySQL, and in an `E'...'` string of PostgreSQL, a backslash
 * takes the next character.
 */
function stringEnd(sql: string, at: number, dialect?: Dialect): number {
  const quote = sql[at]!
  const escapes = hasEscapes(sql, at, dialect)
  let i = at + 1
  while (i < sql.length) {
    if (escapes && sql[i] === '\\') i += 2
    else if (sql[i] !== quote) i++
    else if (sql[i + 1] === quote) i += 2
    else return i + 1
  }
  return -1
}

/** The index after the next `mark`, or -1 when the text has no more of them. */
function indexAfter(text: string, mark: string, from: number): number {
  const end = text.indexOf(mark, from)
  return end === -1 ? -1 : end + mark.length
}

/**
 * The index after the name in quotes that starts at `at`, or -1 when it has no end. In MySQL, a
 * text in double quotes can also be a string.
 */
function nameEnd(sql: string, at: number, dialect?: Dialect): number {
  if (dialect === 'mysql' && sql[at] === '"') return stringEnd(sql, at, dialect)
  return indexAfter(sql, sql[at]!, at + 1)
}

/** The index after the comment that starts at `at`, or `at` for other text. */
function commentEnd(sql: string, at: number, dialect?: Dialect): number {
  const start = sql.slice(at, at + 2)
  const isLine = start === '--' || (dialect === 'mysql' && start[0] === '#')
  if (!isLine && start !== '/*') return at
  const end = isLine ? indexAfter(sql, '\n', at) : indexAfter(sql, '*/', at + 2)
  // A comment with no end goes to the end of the text.
  return end === -1 ? sql.length : end
}

/** A part of a statement: what the skeleton has for it, and the index after it. */
interface Part {
  out: string
  next: number
}

/** The string, the name in quotes or the dollar-quoted body that starts at `at`. */
function quotedPart(sql: string, at: number, dialect?: Dialect): Part | null {
  const orEnd = (end: number): number => (end === -1 ? sql.length : end)
  const char = sql[at]!
  if (char === "'") return { out: "'?'", next: orEnd(stringEnd(sql, at, dialect)) }
  if (char === '"' || char === '`') {
    const next = orEnd(nameEnd(sql, at, dialect))
    const text = sql.slice(at, next)
    // In MySQL, a text in double quotes is a name or a string. A name has no backslash.
    const isString = dialect === 'mysql' && char === '"' && text.includes('\\')
    return { out: isString ? "'?'" : text, next }
  }
  const tag = dollarTag(sql, at)
  return tag ? { out: ' $$ ', next: orEnd(indexAfter(sql, tag, at + tag.length)) } : null
}

/** The start of the dollar-quoted body at `at`, for example `$$`. */
const dollarTag = (sql: string, at: number): string | undefined =>
  sql[at] === '$' ? DOLLAR.exec(sql.slice(at))?.[0] : undefined

/**
 * The statement with no comments, with each string as `'?'` and each dollar-quoted body as
 * `$$`, and with one space between words. The rules match this form.
 */
function skeleton(sql: string, dialect?: Dialect): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const afterComment = commentEnd(sql, i, dialect)
    const part: Part =
      afterComment > i
        ? { out: ' ', next: afterComment }
        : (quotedPart(sql, i, dialect) ?? { out: sql[i]!, next: i + 1 })
    out += part.out
    i = part.next
  }
  const text = out.replace(/\s+/g, ' ')
  // A loop, because a pattern for the end of the text is slow on many spaces.
  let end = text.length
  while (end > 0 && /[;\s]/.test(text[end - 1]!)) end--
  return text.slice(0, end).trim()
}

/** How a bracket changes the depth. */
const DEPTH: Readonly<Record<string, number>> = { '(': 1, '[': 1, ')': -1, ']': -1 }

/** The parts of a list at the commas that are not in parentheses. */
function splitTop(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  let i = 0
  while (i < text.length) {
    const char = text[i]!
    if (/["`']/.test(char)) {
      const end = indexAfter(text, char, i + 1)
      i = end === -1 ? text.length : end
      continue
    }
    if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
    depth += DEPTH[char] ?? 0
    i++
  }
  parts.push(text.slice(start).trim())
  return parts.filter(part => part !== '')
}

/** The text with `instead` for each pair of parentheses and what is in it. */
function outside(text: string, instead = ' '): string {
  let out = ''
  let depth = 0
  for (const char of text) {
    if (char === '(') depth++
    else if (char === ')') {
      depth--
      out += instead
    } else if (depth === 0) out += char
  }
  return out
}

/* ------------------------------------------------------------------------------------------
 * The rules
 * ---------------------------------------------------------------------------------------- */

type Tri = boolean | Unknown
type Risk = 'none' | 'low' | 'high' | Unknown

/** The table locks of PostgreSQL, from weak to strong, and what waits for each. */
const PG_LOCKS: Record<string, { reads: boolean; writes: boolean }> = {
  'ACCESS SHARE': { reads: false, writes: false },
  'ROW SHARE': { reads: false, writes: false },
  'ROW EXCLUSIVE': { reads: false, writes: false },
  'SHARE UPDATE EXCLUSIVE': { reads: false, writes: false },
  SHARE: { reads: false, writes: true },
  'SHARE ROW EXCLUSIVE': { reads: false, writes: true },
  EXCLUSIVE: { reads: false, writes: true },
  'ACCESS EXCLUSIVE': { reads: true, writes: true },
}
const PG_ORDER = Object.keys(PG_LOCKS)

type PgLevel =
  | 'ACCESS SHARE'
  | 'ROW SHARE'
  | 'ROW EXCLUSIVE'
  | 'SHARE UPDATE EXCLUSIVE'
  | 'SHARE'
  | 'SHARE ROW EXCLUSIVE'
  | 'ACCESS EXCLUSIVE'
  | 'none'

const rule = <T>(value: T, name: string, why: string): ExplainFact<T> => ({
  value,
  why,
  source: 'rule',
  rule: name,
})

const finding = (
  code: string,
  severity: ExplainFinding['severity'],
  message: string,
): ExplainFinding => ({ code, severity, message, source: 'rule', rule: code })

/** The lock that a statement takes on PostgreSQL, and the rule that says it. */
interface PgLock {
  level: PgLevel
  rule: string
  why: string
}

type LockFacts = Omit<ExplainLocks, 'source' | 'table'>

const lockRecord = (
  { level, blocksReads, blocksWrites, why, rule }: LockFacts,
  table?: string,
): ExplainLocks => ({
  level,
  blocksReads,
  blocksWrites,
  ...(table === undefined ? {} : { table }),
  why,
  source: 'rule',
  rule,
})

const isRead = (level: PgLevel): boolean => level === 'ACCESS SHARE' || level === 'ROW SHARE'

const SQLITE_READ: LockFacts = {
  level: 'SHARED',
  blocksReads: false,
  blocksWrites: false,
  why: 'SQLite: a read takes a shared lock on the database file.',
  rule: 'sqlite_shared_read',
}

const SQLITE_WRITE: LockFacts = {
  level: 'DATABASE WRITE LOCK',
  blocksReads: 'unknown',
  blocksWrites: true,
  why: 'SQLite has one writer for the database file. Each other writer waits. In WAL mode a reader does not wait. In the other journal modes a reader waits for the commit.',
  rule: 'sqlite_single_writer',
}

const MYSQL_READ: LockFacts = {
  level: 'none',
  blocksReads: false,
  blocksWrites: false,
  why: 'MySQL (InnoDB): a plain read takes no row lock.',
  rule: 'mysql_innodb_plain_read',
}

const MYSQL_ROWS: LockFacts = {
  level: 'ROW LOCKS',
  blocksReads: false,
  blocksWrites: false,
  why: 'MySQL (InnoDB): the statement locks the rows that it changes, not the table. A write to one of these rows waits.',
  rule: 'mysql_innodb_row_locks',
}

const MYSQL_DDL: LockFacts = {
  level: 'unknown',
  blocksReads: 'unknown',
  blocksWrites: 'unknown',
  why: 'MySQL takes an exclusive metadata lock for a part of each schema change. The time that reads and writes wait depends on the version, the storage engine and the ALGORITHM. The explainer does not know them.',
  rule: 'mysql_online_ddl_varies',
}

/** MySQL has one rule each for a read, a data change and a schema change. */
function mysqlLock(level: PgLevel): LockFacts {
  if (isRead(level)) return MYSQL_READ
  return level === 'ROW EXCLUSIVE' ? MYSQL_ROWS : MYSQL_DDL
}

/**
 * The lock of a statement. `pg` is the lock that PostgreSQL takes. The other engines have one
 * rule each for a schema change, a data change and a read.
 */
function lock(dialect: Dialect, pg: PgLock, table?: string): ExplainLocks {
  const { level } = pg
  if (level === 'none') return lockRecord({ ...pg, blocksReads: false, blocksWrites: false })
  if (dialect === 'sqlite') return lockRecord(isRead(level) ? SQLITE_READ : SQLITE_WRITE, table)
  if (dialect === 'mysql') return lockRecord(mysqlLock(level), table)
  const { reads, writes } = PG_LOCKS[level]!
  return lockRecord({ ...pg, blocksReads: reads, blocksWrites: writes }, table)
}

const UNKNOWN_LOCK = (why: string): ExplainLocks =>
  lockRecord({
    level: 'unknown',
    blocksReads: 'unknown',
    blocksWrites: 'unknown',
    why,
    rule: 'unknown_statement',
  })

/** The lock of each form of ALTER TABLE that has no weaker one. */
const alterLock = (why: string): PgLock => ({
  level: 'ACCESS EXCLUSIVE',
  rule: 'pg_alter_table_access_exclusive',
  why,
})

const LOCK_QUEUE = finding(
  'lock_queue',
  'info',
  'An ACCESS EXCLUSIVE lock waits for each transaction that uses the table. Each new query on the table waits behind it. Set lock_timeout for the migration.',
)

const IMPLICIT_COMMIT = finding(
  'implicit_commit',
  'info',
  'MySQL commits before and after each schema change. A failed migration does not roll back.',
)

const DATA_CHANGE = finding(
  'data_change',
  'warning',
  'The statement changes rows. A data change does not go in the migration chain. Use a Benchdog plan: its backfill runs in batches.',
)

/** The findings of each schema change. `strong` is true for an ACCESS EXCLUSIVE lock. */
function ddlFindings(dialect: Dialect, strong = true): ExplainFinding[] {
  if (dialect === 'mysql') return [IMPLICIT_COMMIT]
  return dialect === 'postgres' && strong ? [LOCK_QUEUE] : []
}

interface Draft {
  kind: StatementKind
  table?: string
  locks: ExplainLocks
  rewrite: ExplainFact<Tri>
  reversible: ExplainFact<Tri>
  dataLoss: { risk: Risk; why: string; rule: string }
  nMinusOne: { compatible: Tri; why: string; rule: string }
  findings?: ExplainFinding[]
}

/** The facts of a draft that do not depend on the lock. */
type Facts = Pick<Draft, 'rewrite' | 'reversible' | 'dataLoss' | 'nMinusOne'>

/** The facts of a statement that changes nothing that a person can lose, for one reason. */
const harmless = (name: string, why: string): Facts => ({
  rewrite: rule<Tri>(false, name, why),
  reversible: rule<Tri>(true, name, why),
  dataLoss: { risk: 'none', why, rule: name },
  nMinusOne: { compatible: true, why, rule: name },
})

/** The facts of a statement that the explainer cannot read, for one reason. */
const unknownFacts = (name: string, why: string): Facts => ({
  rewrite: rule<Tri>('unknown', name, why),
  reversible: rule<Tri>('unknown', name, why),
  dataLoss: { risk: 'unknown', why, rule: name },
  nMinusOne: { compatible: 'unknown', why, rule: name },
})

/** What `explainMigration` knows from the statements before this one. */
interface Context {
  /** The temporary tables that the migration made. */
  temp: Set<string>
  /** `table.constraint` gives the column of a CHECK (column IS NOT NULL), and its valid mark. */
  notNullChecks: Map<string, { column: string; valid: boolean }>
}

const newContext = (): Context => ({ temp: new Set(), notNullChecks: new Map() })

const unknownDraft = (why: string): Draft => ({
  kind: 'unknown',
  locks: UNKNOWN_LOCK(why),
  ...unknownFacts('unknown_statement', why),
  findings: [
    finding(
      'unknown_statement',
      'warning',
      'The explainer has no rule for this statement. A person must read it.',
    ),
  ],
})

/** MySQL selects the ALGORITHM, so no schema change has a rewrite that the text shows. */
const MYSQL_REWRITE = rule<Tri>(
  'unknown',
  'mysql_online_ddl_varies',
  'MySQL: the ALGORITHM (INSTANT, INPLACE or COPY) depends on the version and the table. COPY writes the table again.',
)

/** The rewrite of a schema change that only changes the catalog. */
const noRewrite = (dialect: Dialect, name: string, why: string): ExplainFact<Tri> =>
  dialect === 'mysql' ? MYSQL_REWRITE : rule<Tri>(false, name, why)

const DEFAULT_LITERAL =
  /\bDEFAULT\s+(?:'\?'(?:\s*::\s*[\w ."()]+?)?|[-+]?\d+(?:\.\d+)?|TRUE|FALSE|NULL)(?=\s*(?:$|,|\)|NOT\b|NULL\b|CHECK\b|REFERENCES\b|UNIQUE\b|PRIMARY\b|CONSTRAINT\b|COLLATE\b))/i

/** What the definition of a new column says. */
interface ColumnDefinition {
  text: string
  hasDefault: boolean
  /** True for a serial column. */
  serial: boolean
  /** True when the engine computes the value of each row. */
  computed: boolean
  /** True for a NOT NULL column that has no value for the rows that are there. */
  noValue: boolean
}

function columnDefinition(text: string): ColumnDefinition {
  // The rules read the type and the options only: a column can have the name `default`.
  const definition = text.replace(new RegExp(`^${ID}\\s*`), '')
  const hasDefault = /\bDEFAULT\b/i.test(definition)
  const serial = /^(?:small|big)?serial\b/i.test(definition)
  const computed = serial || /\bGENERATED\b/i.test(definition)
  return {
    text: definition,
    hasDefault,
    serial,
    computed,
    noValue: /\bNOT\s+NULL\b/i.test(definition) && !hasDefault && !computed,
  }
}

const PG_COMPUTED_COLUMN =
  'PostgreSQL: a serial, an identity or a stored generated column needs a value for each row. The table is written again.'

const PG_NO_DEFAULT = rule<Tri>(
  false,
  'pg_add_column_no_default',
  'PostgreSQL: a column with no default is in the catalog only. The rows stay as they are.',
)

const PG_CONSTANT_DEFAULT = rule<Tri>(
  false,
  'pg_add_column_constant_default',
  'PostgreSQL 11 and later: a constant default is in the catalog. The rows stay as they are.',
)

const PG_OTHER_DEFAULT = rule<Tri>(
  'unknown',
  'pg_add_column_default_volatility',
  'PostgreSQL: a default that is volatile (for example random() or clock_timestamp()) writes the table again. The explainer does not know the volatility of this expression.',
)

const SQLITE_ADD_COLUMN = rule<Tri>(
  false,
  'sqlite_add_column_no_rewrite',
  'SQLite: ADD COLUMN changes the schema text only. It does not write the rows.',
)

function pgAddColumnRewrite({
  text,
  hasDefault,
  serial,
  computed,
}: ColumnDefinition): ExplainFact<Tri> {
  if (computed) {
    const stored = serial || /\b(?:STORED|IDENTITY)\b/i.test(text)
    return rule<Tri>(
      stored ? true : 'unknown',
      'pg_add_column_computed_rewrites',
      PG_COMPUTED_COLUMN,
    )
  }
  if (!hasDefault) return PG_NO_DEFAULT
  return DEFAULT_LITERAL.test(text) ? PG_CONSTANT_DEFAULT : PG_OTHER_DEFAULT
}

function addColumnRewrite(dialect: Dialect, column: ColumnDefinition): ExplainFact<Tri> {
  if (dialect === 'mysql') return MYSQL_REWRITE
  return dialect === 'sqlite' ? SQLITE_ADD_COLUMN : pgAddColumnRewrite(column)
}

const NOT_NULL_NO_DEFAULT = finding(
  'not_null_no_default',
  'error',
  'A NOT NULL column with no default fails on a table that has rows. Add the column as nullable, backfill it, then set NOT NULL.',
)

const INLINE_FOREIGN_KEY = finding(
  'inline_foreign_key',
  'warning',
  'The column has a foreign key. PostgreSQL also takes a SHARE ROW EXCLUSIVE lock on the other table. Add the constraint as NOT VALID in a second step.',
)

const INLINE_UNIQUE = finding(
  'inline_unique',
  'warning',
  'The column has a unique constraint. The engine builds its index while it holds the lock of the statement.',
)

const addColumnFindings = (
  dialect: Dialect,
  { text, noValue }: ColumnDefinition,
): ExplainFinding[] => [
  ...(noValue ? [NOT_NULL_NO_DEFAULT] : []),
  ...(/\bREFERENCES\b/i.test(text) ? [INLINE_FOREIGN_KEY] : []),
  ...(/\b(?:UNIQUE|PRIMARY\s+KEY)\b/i.test(text) ? [INLINE_UNIQUE] : []),
  ...ddlFindings(dialect),
]

const ADD_COLUMN_LOCK = alterLock(
  'PostgreSQL: ALTER TABLE ... ADD COLUMN takes an ACCESS EXCLUSIVE lock. The lock is short when there is no rewrite.',
)

const BREAKS_OLD_INSERTS: Draft['nMinusOne'] = {
  compatible: false,
  why: 'The old code does not write the column. Each INSERT of the old code fails.',
  rule: 'not_null_breaks_old_inserts',
}

const OLD_INSERTS_WORK: Draft['nMinusOne'] = {
  compatible: true,
  why: 'The old code does not read or write the column. Its INSERT gets NULL or the default.',
  rule: 'additive_change',
}

function addColumn(dialect: Dialect, table: string, text: string): Draft {
  const column = columnDefinition(text)
  return {
    kind: 'add_column',
    table,
    locks: lock(dialect, ADD_COLUMN_LOCK),
    rewrite: addColumnRewrite(dialect, column),
    reversible: rule<Tri>(
      true,
      'add_column_reversible',
      'DROP COLUMN removes the column. The values that were written to the new column are lost.',
    ),
    dataLoss: {
      risk: 'none',
      why: 'A new column changes no value that is there.',
      rule: 'add_only',
    },
    nMinusOne: column.noValue ? BREAKS_OLD_INSERTS : OLD_INSERTS_WORK,
    findings: addColumnFindings(dialect, column),
  }
}

const DROP_COLUMN_LOCK = alterLock(
  'PostgreSQL: ALTER TABLE ... DROP COLUMN takes an ACCESS EXCLUSIVE lock. The lock is short.',
)

const DROP_COLUMN_REWRITE: Record<Dialect, ExplainFact<Tri>> = {
  postgres: rule<Tri>(
    false,
    'pg_drop_column_no_rewrite',
    'PostgreSQL: DROP COLUMN marks the column as dropped in the catalog. The space stays until the table is written again.',
  ),
  mysql: MYSQL_REWRITE,
  sqlite: rule<Tri>(
    true,
    'sqlite_drop_column_rewrites',
    'SQLite 3.35 and later: DROP COLUMN writes each row again to remove the values.',
  ),
}

const dropColumn = (dialect: Dialect, table: string): Draft => ({
  kind: 'drop_column',
  table,
  locks: lock(dialect, DROP_COLUMN_LOCK),
  rewrite: DROP_COLUMN_REWRITE[dialect],
  reversible: rule<Tri>(
    false,
    'drop_loses_data',
    'The values of the column are gone. Only a restore from a backup brings them back.',
  ),
  dataLoss: {
    risk: 'high',
    why: 'The statement removes each value of the column.',
    rule: 'drop_loses_data',
  },
  nMinusOne: {
    compatible: false,
    why: 'Old code that reads or writes the column fails.',
    rule: 'removal_breaks_old_code',
  },
  findings: ddlFindings(dialect),
})

const NO_LOSS = {
  risk: 'none' as const,
  why: 'The statement changes no value.',
  rule: 'schema_only',
}

const UNSUPPORTED_SQLITE = finding(
  'sqlite_unsupported',
  'error',
  'SQLite does not have this form of ALTER TABLE. The change needs a new table.',
)

const sqliteRefuses = (dialect: Dialect): ExplainFinding[] =>
  dialect === 'sqlite' ? [UNSUPPORTED_SQLITE] : []

/** The table of an ALTER TABLE, and what the statements before it made. */
interface Alter {
  dialect: Dialect
  table: string
  context: Context
}

const unknownAlter = ({ table }: Alter, what = 'form of ALTER TABLE'): Draft => ({
  ...unknownDraft(`The explainer has no rule for this ${what}.`),
  table,
})

/** The facts of a schema change that takes the strong lock and changes the catalog only. */
type CatalogFacts = Pick<Draft, 'reversible' | 'nMinusOne'>

const RENAME_BACK = rule<Tri>(true, 'rename_reversible', 'A second rename puts the old name back.')

const OLD_DEFAULT_BACK = rule<Tri>(
  true,
  'default_is_catalog',
  'The default is in the catalog only. A second statement puts the old default back.',
)

const CATALOG_CHANGES = {
  drop_constraint: {
    reversible: rule<Tri>(
      true,
      'object_with_no_data',
      'A constraint holds no data. Add it again from its definition. The engine then checks the rows again.',
    ),
    nMinusOne: {
      compatible: true,
      why: 'The old code wrote rows that pass the constraint. It works with no constraint.',
      rule: 'less_strict',
    },
  },
  rename_table: {
    reversible: RENAME_BACK,
    nMinusOne: {
      compatible: false,
      why: 'Old code that uses the old name of the table fails.',
      rule: 'rename_breaks_old_code',
    },
  },
  rename_column: {
    reversible: RENAME_BACK,
    nMinusOne: {
      compatible: false,
      why: 'Old code that uses the old name of the column fails.',
      rule: 'rename_breaks_old_code',
    },
  },
  set_not_null: {
    reversible: rule<Tri>(
      true,
      'set_not_null_reversible',
      'DROP NOT NULL removes the rule. No value changes.',
    ),
    nMinusOne: {
      compatible: 'unknown',
      why: 'Old code that writes NULL to the column fails. The explainer does not know what the old code writes.',
      rule: 'constraint_on_old_writes',
    },
  },
  drop_not_null: {
    reversible: rule<Tri>(
      'unknown',
      'not_null_back_depends',
      'SET NOT NULL puts the rule back only when no row has NULL. A write after this statement can add a NULL.',
    ),
    nMinusOne: {
      compatible: true,
      why: 'The old code wrote a value. It works with no rule.',
      rule: 'less_strict',
    },
  },
  set_default: {
    reversible: OLD_DEFAULT_BACK,
    nMinusOne: {
      compatible: true,
      why: 'The default is used only for a new row that has no value for the column.',
      rule: 'default_for_new_rows',
    },
  },
  drop_default: {
    reversible: OLD_DEFAULT_BACK,
    nMinusOne: {
      compatible: 'unknown',
      why: 'Old code that does not write the column gets NULL. That fails when the column is NOT NULL. The explainer does not know what the old code writes.',
      rule: 'default_removed',
    },
  },
} satisfies Partial<Record<StatementKind, CatalogFacts>>

const CATALOG_LOCK = alterLock(
  'PostgreSQL: this form of ALTER TABLE takes an ACCESS EXCLUSIVE lock.',
)

/** A schema change that takes the strong lock for a short time and changes the catalog only. */
const catalogChange = (
  { dialect, table }: Alter,
  kind: keyof typeof CATALOG_CHANGES,
  findings: ExplainFinding[] = [],
): Draft => ({
  kind,
  table,
  locks: lock(dialect, CATALOG_LOCK),
  rewrite: noRewrite(dialect, 'catalog_only', 'The statement changes the catalog only.'),
  ...CATALOG_CHANGES[kind],
  dataLoss: NO_LOSS,
  findings: [...findings, ...ddlFindings(dialect)],
})

type ConstraintType = 'check' | 'foreign_key' | 'unique' | 'primary_key'

const CONSTRAINT_TYPES: readonly (readonly [RegExp, ConstraintType])[] = [
  [/^CHECK\b/i, 'check'],
  [/^FOREIGN\s+KEY\b/i, 'foreign_key'],
  [/^UNIQUE\b/i, 'unique'],
  [/^PRIMARY\s+KEY\b/i, 'primary_key'],
]

const NOT_VALID = finding(
  'constraint_not_valid',
  'info',
  'NOT VALID: the engine does not read the rows that are there. It checks each new write. VALIDATE CONSTRAINT checks the old rows later.',
)

const SCAN_UNDER_LOCK = finding(
  'constraint_scan_under_lock',
  'warning',
  'The engine reads each row of the table while it holds the lock. Add the constraint as NOT VALID, then run VALIDATE CONSTRAINT.',
)

const BUILDS_INDEX = finding(
  'constraint_builds_index',
  'warning',
  'The engine builds a unique index while it holds the lock. On PostgreSQL, make the index with CREATE UNIQUE INDEX CONCURRENTLY first, then add the constraint with USING INDEX.',
)

const isNotValid = (body: string): boolean => /\bNOT\s+VALID\b/i.test(body)

/** What the engine does with the rows that are there when it adds the constraint. */
function constraintScan(type: ConstraintType, body: string): ExplainFinding[] {
  if (type === 'check' || type === 'foreign_key') {
    return [isNotValid(body) ? NOT_VALID : SCAN_UNDER_LOCK]
  }
  return /\bUSING\s+INDEX\b/i.test(body) ? [] : [BUILDS_INDEX]
}

/** Keeps a CHECK (column IS NOT NULL): when it is valid, it proves a later SET NOT NULL. */
function rememberCheck({ table, context }: Alter, name: string, body: string): void {
  const check = new RegExp(`^CHECK\\s*\\(\\s*(${ID})\\s+IS\\s+NOT\\s+NULL\\s*\\)`, 'i').exec(body)
  if (!check) return
  context.notNullChecks.set(`${table}.${bare(name)}`, {
    column: bare(check[1]!),
    valid: !isNotValid(body),
  })
}

const FOREIGN_KEY_LOCK: PgLock = {
  level: 'SHARE ROW EXCLUSIVE',
  rule: 'pg_add_foreign_key_share_row_exclusive',
  why: 'PostgreSQL: ADD FOREIGN KEY takes a SHARE ROW EXCLUSIVE lock on the table and on the table that it refers to.',
}

const ADD_CONSTRAINT_LOCK = alterLock('PostgreSQL: ADD CONSTRAINT takes an ACCESS EXCLUSIVE lock.')

const ADD_CONSTRAINT_FACTS: Omit<Facts, 'rewrite'> = {
  reversible: rule<Tri>(
    true,
    'constraint_reversible',
    'DROP CONSTRAINT removes it. It holds no data.',
  ),
  dataLoss: NO_LOSS,
  nMinusOne: {
    compatible: 'unknown',
    why: 'The engine checks each new write. Old code that writes a row that breaks the constraint fails. The explainer does not know what the old code writes.',
    rule: 'constraint_on_old_writes',
  },
}

function addConstraint(alter: Alter, text: string): Draft {
  const { dialect, table } = alter
  const named = new RegExp(`^ADD\\s+CONSTRAINT\\s+(${ID})\\s+(.*)$`, 'i').exec(text)
  const body = named ? named[2]! : text.replace(/^ADD\s+/i, '')
  const type = CONSTRAINT_TYPES.find(([start]) => start.test(body))?.[1]
  if (!type) return unknownAlter(alter, 'constraint')
  if (named) rememberCheck(alter, named[1]!, body)
  const foreignKey = type === 'foreign_key'
  return {
    kind: 'add_constraint',
    table,
    locks: lock(dialect, foreignKey ? FOREIGN_KEY_LOCK : ADD_CONSTRAINT_LOCK),
    rewrite: noRewrite(
      dialect,
      'constraint_no_rewrite',
      'A constraint does not write the rows again.',
    ),
    ...ADD_CONSTRAINT_FACTS,
    findings: [
      ...ddlFindings(dialect, !foreignKey),
      ...sqliteRefuses(dialect),
      ...constraintScan(type, body),
    ],
  }
}

const VALIDATE_LOCK: PgLock = {
  level: 'SHARE UPDATE EXCLUSIVE',
  rule: 'pg_validate_constraint_share_update_exclusive',
  why: 'PostgreSQL: VALIDATE CONSTRAINT takes a SHARE UPDATE EXCLUSIVE lock. Reads and writes go on. For a foreign key it also takes a ROW SHARE lock on the other table.',
}

const VALIDATE_FACTS: Facts = {
  rewrite: rule<Tri>(
    false,
    'validate_no_rewrite',
    'The statement reads the rows. It does not write them.',
  ),
  reversible: rule<Tri>(
    true,
    'validate_changes_mark',
    'The statement changes only the valid mark of the constraint.',
  ),
  dataLoss: NO_LOSS,
  nMinusOne: {
    compatible: true,
    why: 'The constraint is there before this statement. Each write is checked before and after it.',
    rule: 'validate_no_new_rule',
  },
}

const VALIDATE_SCANS = finding(
  'validate_scans',
  'info',
  'The engine reads each row of the table. The statement fails when a row breaks the constraint.',
)

/** A finding for a statement that only PostgreSQL has. */
const onlyPostgres = (dialect: Dialect, what: string): ExplainFinding[] =>
  dialect === 'postgres' ? [] : [finding('postgres_only', 'error', `Only PostgreSQL has ${what}.`)]

function validateConstraint({ dialect, table, context }: Alter, name: string): Draft {
  const check = context.notNullChecks.get(`${table}.${bare(name)}`)
  if (check) check.valid = true
  return {
    kind: 'validate_constraint',
    table,
    locks: lock(dialect, VALIDATE_LOCK),
    ...VALIDATE_FACTS,
    findings: [VALIDATE_SCANS, ...onlyPostgres(dialect, 'VALIDATE CONSTRAINT')],
  }
}

function dropConstraint(alter: Alter, name: string): Draft {
  // The CHECK is gone, so it does not prove NOT NULL for a later statement.
  alter.context.notNullChecks.delete(`${alter.table}.${bare(name)}`)
  return catalogChange(alter, 'drop_constraint', sqliteRefuses(alter.dialect))
}

function renameTable(alter: Alter): Draft {
  // A later table with the old name is not temporary.
  alter.context.temp.delete(alter.table)
  return catalogChange(alter, 'rename_table')
}

const TYPE_LOCK = alterLock(
  'PostgreSQL: ALTER COLUMN ... TYPE takes an ACCESS EXCLUSIVE lock. It holds the lock for the time of the rewrite.',
)

const TYPE_DEPENDS =
  'The result depends on the old type and the new type. The explainer reads the statement only: it does not know the old type.'

const TYPE_FACTS: Facts = {
  ...unknownFacts('type_change_depends', TYPE_DEPENDS),
  rewrite: rule<Tri>(
    'unknown',
    'pg_alter_type_rewrite_depends',
    'PostgreSQL: a change to a type with the same binary form (for example varchar(50) to varchar(100) or to text) does not write the table again. Each other change does. The explainer does not know the old type.',
  ),
  dataLoss: {
    risk: 'unknown',
    why: `A change to a smaller type can lose a part of a value. ${TYPE_DEPENDS}`,
    rule: 'type_change_depends',
  },
}

const TYPE_CHANGE = finding(
  'type_change',
  'warning',
  'A type change can write the table and its indexes again under an ACCESS EXCLUSIVE lock. Use a Benchdog plan with a new column.',
)

const alterType = ({ dialect, table }: Alter): Draft => ({
  kind: 'alter_column_type',
  table,
  locks: lock(dialect, TYPE_LOCK),
  ...TYPE_FACTS,
  findings: [
    TYPE_CHANGE,
    ...sqliteRefuses(dialect),
    ...(dialect === 'postgres' ? [LOCK_QUEUE] : []),
  ],
})

const SCAN_SKIPPED = finding(
  'not_null_scan_skipped',
  'info',
  'PostgreSQL 12 and later: a valid CHECK (column IS NOT NULL) proves that no row has NULL. The engine does not read the table.',
)

const FULL_SCAN = finding(
  'not_null_full_scan',
  'warning',
  'The engine reads each row of the table while it holds the ACCESS EXCLUSIVE lock. On PostgreSQL 12 and later, add CHECK (column IS NOT NULL) NOT VALID and validate it first.',
)

function setNotNull(alter: Alter, column: string): Draft {
  const { dialect, table, context } = alter
  const proven = [...context.notNullChecks.entries()].some(
    ([key, check]) => key.startsWith(`${table}.`) && check.column === column && check.valid,
  )
  const scan = proven ? SCAN_SKIPPED : FULL_SCAN
  return catalogChange(alter, 'set_not_null', [scan, ...sqliteRefuses(dialect)])
}

/** A change that SQLite does not have. */
const columnChange =
  (kind: 'drop_not_null' | 'set_default' | 'drop_default') =>
  (alter: Alter): Draft =>
    catalogChange(alter, kind, sqliteRefuses(alter.dialect))

/** The rules for the text after `ALTER COLUMN name`. The first one that matches gives the draft. */
const COLUMN_RULES: readonly (readonly [RegExp, (alter: Alter, column: string) => Draft])[] = [
  [/^(?:SET\s+DATA\s+)?TYPE\b/i, alterType],
  [/^SET\s+NOT\s+NULL$/i, setNotNull],
  [/^DROP\s+NOT\s+NULL$/i, columnChange('drop_not_null')],
  [/^SET\s+DEFAULT\b/i, columnChange('set_default')],
  [/^DROP\s+DEFAULT$/i, columnChange('drop_default')],
]

function alterColumn(alter: Alter, column: string, change: string): Draft {
  const found = COLUMN_RULES.find(([pattern]) => pattern.test(change))
  return found ? found[1](alter, bare(column)) : unknownAlter(alter, 'form of ALTER COLUMN')
}

const MODIFY_DEPENDS =
  'MODIFY and CHANGE write the full definition of the column. The explainer does not know the old definition, so it does not know what changes.'

const modifyColumn = ({ dialect, table }: Alter): Draft => ({
  kind: 'modify_column',
  table,
  locks: dialect === 'mysql' ? lockRecord(MYSQL_DDL) : UNKNOWN_LOCK(MODIFY_DEPENDS),
  ...unknownFacts('modify_depends', MODIFY_DEPENDS),
  findings:
    dialect === 'mysql'
      ? [IMPLICIT_COMMIT]
      : [finding('mysql_only', 'error', 'Only MySQL has MODIFY and CHANGE.')],
})

/**
 * The rules for one action of ALTER TABLE. The first one that matches gives the draft. So a form
 * with no rule comes before the rule that reads it as the name of a column.
 */
const ALTER_RULES: readonly (readonly [RegExp, (alter: Alter, match: RegExpExecArray) => Draft])[] =
  [
    [
      /^ADD\s+(?:CONSTRAINT|CHECK|FOREIGN\s+KEY|UNIQUE|PRIMARY\s+KEY)\b/i,
      (alter, { input }) => addConstraint(alter, input),
    ],
    [/^ADD\s+(?:INDEX|KEY|FULLTEXT|SPATIAL|PARTITION)\b/i, alter => unknownAlter(alter)],
    [
      /^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(.+)$/i,
      ({ dialect, table }, m) => addColumn(dialect, table, m[1]!),
    ],
    [
      new RegExp(`^VALIDATE\\s+CONSTRAINT\\s+(${ID})$`, 'i'),
      (alter, m) => validateConstraint(alter, m[1]!),
    ],
    [
      new RegExp(
        `^DROP\\s+CONSTRAINT\\s+(?:IF\\s+EXISTS\\s+)?(${ID})(?:\\s+(?:CASCADE|RESTRICT))?$`,
        'i',
      ),
      (alter, m) => dropConstraint(alter, m[1]!),
    ],
    [
      /^DROP\s+(?:PRIMARY\s+KEY|FOREIGN\s+KEY|INDEX|KEY|PARTITION|DEFAULT|NOT\s+NULL|IDENTITY|EXPRESSION)\b/i,
      alter => unknownAlter(alter),
    ],
    [
      new RegExp(
        `^DROP\\s+(?:COLUMN\\s+)?(?:IF\\s+EXISTS\\s+)?${ID}(?:\\s+(?:CASCADE|RESTRICT))?$`,
        'i',
      ),
      ({ dialect, table }) => dropColumn(dialect, table),
    ],
    [/^RENAME\s+(?:CONSTRAINT|INDEX|KEY)\b/i, alter => unknownAlter(alter)],
    [new RegExp(`^RENAME\\s+(?:TO|AS)\\s+${NAME}$`, 'i'), renameTable],
    [
      new RegExp(`^RENAME\\s+(?:COLUMN\\s+)?${ID}\\s+TO\\s+${ID}$`, 'i'),
      alter => catalogChange(alter, 'rename_column'),
    ],
    [
      new RegExp(`^ALTER\\s+(?:COLUMN\\s+)?(${ID})\\s+(.+)$`, 'i'),
      (alter, m) => alterColumn(alter, m[1]!, m[2]!),
    ],
    [/^(?:MODIFY|CHANGE)\b/i, modifyColumn],
  ]

/** One action of ALTER TABLE: the text after the table name, to the next comma. */
function alterAction(alter: Alter, action: string): Draft {
  for (const [pattern, draft] of ALTER_RULES) {
    const match = pattern.exec(action)
    if (match) return draft(alter, match)
  }
  return unknownAlter(alter)
}

const RISK_ORDER: Risk[] = ['none', 'low', 'unknown', 'high']

/** The item with the largest value of `order`. For two that are equal, the first one. */
const worst = <T>(items: T[], order: (item: T) => number): T =>
  items.reduce((found, item) => (order(item) > order(found) ? item : found))

function lockOrder({ locks }: Draft): number {
  if (locks.level === 'ACCESS EXCLUSIVE') return 100
  return locks.level === 'unknown' ? 50 : PG_ORDER.indexOf(locks.level)
}

function badness(value: Tri, bad: boolean): number {
  if (value === bad) return 2
  return value === 'unknown' ? 1 : 0
}

/** One record for an ALTER TABLE with more than one action: the worst value of each field. */
function mergeDrafts(table: string, drafts: Draft[]): Draft {
  const [first] = drafts
  if (drafts.length === 1) return first!
  const kinds = new Set(drafts.map(draft => draft.kind))
  const findings = drafts.flatMap(draft => draft.findings ?? [])
  return {
    kind: kinds.size === 1 ? first!.kind : 'alter_table',
    table,
    locks: worst(drafts, lockOrder).locks,
    // True is the bad value of a rewrite. False is the bad value of the other two.
    rewrite: worst(drafts, draft => badness(draft.rewrite.value, true)).rewrite,
    reversible: worst(drafts, draft => badness(draft.reversible.value, false)).reversible,
    dataLoss: worst(drafts, draft => RISK_ORDER.indexOf(draft.dataLoss.risk)).dataLoss,
    nMinusOne: worst(drafts, draft => badness(draft.nMinusOne.compatible, false)).nMinusOne,
    findings: [...new Map(findings.map(item => [item.code, item])).values()],
  }
}

const LEDGER_GUARD = (dialect: Dialect, table = 'benchdog_migrations'): Draft => ({
  kind: 'ledger_guard',
  table,
  locks: lock(
    dialect,
    {
      level: 'ACCESS SHARE',
      rule: 'benchdog_ledger_guard',
      why: 'The ledger guard reads one row of the ledger. It fails when the migration is not in the cleanup_merged phase.',
    },
    'benchdog_migrations',
  ),
  ...harmless('benchdog_ledger_guard', 'The guard changes no table of the app.'),
  findings: [],
})

const LEDGER_UPDATE = (dialect: Dialect): Draft => ({
  kind: 'ledger_update',
  table: 'benchdog_migrations',
  locks: lock(dialect, {
    level: 'ROW EXCLUSIVE',
    rule: 'benchdog_ledger_update',
    why: 'The call changes the row of the migration in the ledger.',
  }),
  ...harmless('benchdog_ledger_update', 'The call changes no table of the app.'),
  rewrite: rule<Tri>(false, 'benchdog_ledger_update', 'The call changes one row of the ledger.'),
  reversible: rule<Tri>(
    false,
    'benchdog_ledger_update',
    'The phase machine has no edge back from the contracted phase.',
  ),
  findings: [],
})

/** What a data change does with the rows that are there. */
type RowFacts = Pick<Draft, 'reversible' | 'dataLoss'>

const ADDS_ROWS: RowFacts = {
  reversible: rule<Tri>(
    'unknown',
    'insert_back_depends',
    'A DELETE of the new rows is the way back. The statement does not say how to find them.',
  ),
  dataLoss: { risk: 'none', why: 'An INSERT changes no row that is there.', rule: 'add_only' },
}

const OLD_VALUES_LOST = rule<Tri>(
  false,
  'old_values_not_kept',
  'The statement does not keep the old values.',
)

const REMOVES_ROWS: RowFacts = {
  reversible: OLD_VALUES_LOST,
  dataLoss: { risk: 'high', why: 'The statement removes rows.', rule: 'delete_removes_rows' },
}

const CHANGES_ROWS: RowFacts = {
  reversible: OLD_VALUES_LOST,
  dataLoss: {
    risk: 'unknown',
    why: 'The statement writes new values over old values. The explainer does not know if another column still has the old values.',
    rule: 'overwrite_depends',
  },
}

type DataKind = 'insert' | 'update' | 'delete'

/** An INSERT that changes the row with the same key. A REPLACE removes that row. */
const UPSERT =
  /^(?:INSERT\s+OR\s+)?REPLACE\b|\bON\s+(?:CONFLICT\b.*\bDO\s+UPDATE|DUPLICATE\s+KEY\s+UPDATE)\b/i

function rowFacts(kind: DataKind, s: string): RowFacts {
  if (kind === 'delete') return REMOVES_ROWS
  return kind === 'insert' && !UPSERT.test(s) ? ADDS_ROWS : CHANGES_ROWS
}

const ALL_ROWS = finding(
  'all_rows',
  'warning',
  'The statement has no WHERE. It locks each row of the table until the transaction ends. A write to the table waits for that time.',
)

const DATA_LOCK: PgLock = {
  level: 'ROW EXCLUSIVE',
  rule: 'pg_dml_row_exclusive',
  why: 'PostgreSQL: INSERT, UPDATE and DELETE take a ROW EXCLUSIVE lock on the table. Reads and writes go on. A write to a row that the statement changed waits.',
}

function dml(dialect: Dialect, kind: DataKind, table: string, s: string): Draft {
  const allRows = kind !== 'insert' && !/\bWHERE\b/i.test(outside(s))
  return {
    kind,
    table,
    locks: lock(dialect, DATA_LOCK),
    rewrite: rule<Tri>(
      false,
      'dml_no_rewrite',
      'A data change writes rows. It does not write the table again as a schema change does.',
    ),
    ...rowFacts(kind, s),
    nMinusOne: {
      compatible: 'unknown',
      why: 'It depends on the rows and on the code. The explainer reads the statement only.',
      rule: 'data_change_depends',
    },
    findings: [DATA_CHANGE, ...(allRows ? [ALL_ROWS] : [])],
  }
}

const TRANSACTION_OPTION =
  'WORK|TRANSACTION|DEFERRED|IMMEDIATE|EXCLUSIVE|ISOLATION|LEVEL|SERIALIZABLE|REPEATABLE|READ|COMMITTED|UNCOMMITTED|WRITE|ONLY|NOT|DEFERRABLE|AND|NO|CHAIN|RELEASE|WITH|CONSISTENT|SNAPSHOT'

/**
 * The full text of a statement that starts or ends a transaction. With other text after it, the
 * statement can be the end of a routine and the statements after it (`END // DROP TABLE a //`).
 */
const TRANSACTION = new RegExp(
  [
    `^(?:BEGIN|START\\s+TRANSACTION|COMMIT|END|ROLLBACK)(?:(?:\\s?,\\s?|\\s)(?:${TRANSACTION_OPTION})\\b)*$`,
    `^(?:COMMIT|ROLLBACK)\\s+PREPARED\\s+'\\?'$`,
    `^(?:SAVEPOINT|(?:RELEASE|ROLLBACK(?:\\s+(?:WORK|TRANSACTION))?\\s+TO)(?:\\s+SAVEPOINT)?)\\s+${ID}$`,
  ].join('|'),
  'i',
)

/** True for a temporary table of this migration. A name with a schema is another table. */
function isTemporary(name: string, context: Context): boolean {
  const table = bare(name)
  if (isGuardTable(table)) return true
  const schema = name.match(new RegExp(ID, 'g'))!.length > 1
  return context.temp.has(table) && (!schema || /^"?pg_temp/i.test(name))
}

/** One statement: its text, its skeleton, and what the statements before it made. */
interface Reading {
  sql: string
  s: string
  dialect: Dialect
  context: Context
}

/** True for the block that the compiler writes as the ledger guard: it changes nothing. */
const isLedgerGuard = (sql: string): boolean =>
  /benchdog_migrations/.test(sql) &&
  /RAISE\s+EXCEPTION/i.test(sql) &&
  !/\b(?:UPDATE|INSERT|DELETE|ALTER|DROP|CREATE|TRUNCATE|EXECUTE)\b/i.test(
    sql.replace(/'(?:[^']|'')*'/g, "''"),
  )

function doBlock({ sql, dialect }: Reading): Draft {
  if (isLedgerGuard(sql)) return LEDGER_GUARD(dialect)
  const why = 'A DO block runs code. The explainer does not read the code of a block.'
  return {
    ...unknownDraft(why),
    kind: 'do_block',
    findings: [finding('opaque_code', 'warning', `${why} A person must read it.`)],
  }
}

/** A statement that locks no table and changes nothing, for one reason. */
const noEffect = (dialect: Dialect, kind: StatementKind, name: string, why: string): Draft => ({
  kind,
  locks: lock(dialect, { level: 'none', rule: name, why }),
  ...harmless(name, why),
})

const transaction = ({ dialect }: Reading): Draft =>
  noEffect(
    dialect,
    'transaction',
    'transaction_control',
    'The statement starts or ends a transaction. It changes no table.',
  )

const FUNCTION_LOCK: PgLock = {
  level: 'none',
  rule: 'function_no_table_lock',
  why: 'A function is not a table. The statement locks no table.',
}

const FUNCTION_REWRITE = rule<Tri>(
  false,
  'function_no_table_lock',
  'The statement changes no table.',
)

/** An object that holds no data can be made again. */
const noData = (why: string): ExplainFact<Tri> => rule<Tri>(true, 'object_with_no_data', why)

const NEW_FUNCTION: CatalogFacts = {
  reversible: noData('DROP FUNCTION removes it. It holds no data.'),
  nMinusOne: {
    compatible: true,
    why: 'The old code does not call a new function.',
    rule: 'additive_change',
  },
}

const REPLACED_FUNCTION: CatalogFacts = {
  reversible: rule<Tri>(
    'unknown',
    'replace_drops_old_body',
    'OR REPLACE removes the old body when the function is there. The statement does not have the old body.',
  ),
  nMinusOne: {
    compatible: 'unknown',
    why: 'OR REPLACE changes a function that old code or a trigger can call. The explainer does not know the callers.',
    rule: 'replace_changes_callers',
  },
}

const createFunction = ({ dialect }: Reading, replace: boolean): Draft => ({
  kind: 'create_function',
  locks: lock(dialect, FUNCTION_LOCK),
  rewrite: FUNCTION_REWRITE,
  ...(replace ? REPLACED_FUNCTION : NEW_FUNCTION),
  dataLoss: NO_LOSS,
  findings:
    dialect === 'sqlite'
      ? [finding('sqlite_unsupported_function', 'error', 'SQLite has no CREATE FUNCTION.')]
      : [],
})

const dropFunction = ({ dialect }: Reading): Draft => ({
  kind: 'drop_function',
  locks: lock(dialect, FUNCTION_LOCK),
  rewrite: FUNCTION_REWRITE,
  reversible: noData('A function holds no data. Make it again from its definition.'),
  dataLoss: NO_LOSS,
  nMinusOne: {
    compatible: 'unknown',
    why: 'Old code or a trigger that calls the function fails. The explainer does not know the callers.',
    rule: 'removal_of_callable',
  },
})

const triggerRewrite = (dialect: Dialect): ExplainFact<Tri> =>
  noRewrite(dialect, 'trigger_no_rewrite', 'A trigger does not write the rows that are there.')

const CREATE_TRIGGER_LOCK: PgLock = {
  level: 'SHARE ROW EXCLUSIVE',
  rule: 'pg_create_trigger_share_row_exclusive',
  why: 'PostgreSQL: CREATE TRIGGER takes a SHARE ROW EXCLUSIVE lock on the table. Reads go on. A write waits for the short time of the statement.',
}

const createTrigger = ({ dialect }: Reading, table: string): Draft => ({
  kind: 'create_trigger',
  table: bare(table),
  locks: lock(dialect, CREATE_TRIGGER_LOCK),
  rewrite: triggerRewrite(dialect),
  reversible: noData('DROP TRIGGER removes it. It holds no data.'),
  dataLoss: NO_LOSS,
  nMinusOne: {
    compatible: 'unknown',
    why: 'The trigger runs for each write of the old code. The result depends on the body of the trigger. The explainer does not read it.',
    rule: 'trigger_body_not_read',
  },
  findings: ddlFindings(dialect, false),
})

const DROP_TRIGGER_LOCK: PgLock = {
  level: 'ACCESS EXCLUSIVE',
  rule: 'pg_drop_trigger_access_exclusive',
  why: 'PostgreSQL: DROP TRIGGER takes an ACCESS EXCLUSIVE lock on the table. The lock is short.',
}

/** The table of a statement that can have no table in its text. */
const tableIn = (name: string | undefined): { table?: string } =>
  name ? { table: bare(name) } : {}

const dropTrigger = ({ dialect }: Reading, table: string | undefined): Draft => ({
  kind: 'drop_trigger',
  ...tableIn(table),
  locks: lock(dialect, DROP_TRIGGER_LOCK),
  rewrite: triggerRewrite(dialect),
  reversible: noData('A trigger holds no data. Make it again from its definition.'),
  dataLoss: NO_LOSS,
  nMinusOne: {
    compatible: 'unknown',
    why: 'The writes of the old code do not get the work of the trigger after this statement. The explainer does not read the body of the trigger.',
    rule: 'trigger_body_not_read',
  },
  findings: ddlFindings(dialect),
})

const INDEX_LOCK: PgLock = {
  level: 'SHARE',
  rule: 'pg_create_index_share',
  why: 'PostgreSQL: CREATE INDEX takes a SHARE lock for the time of the build. Reads go on. Each write waits.',
}

const CONCURRENT_INDEX_LOCK: PgLock = {
  level: 'SHARE UPDATE EXCLUSIVE',
  rule: 'pg_create_index_concurrently',
  why: 'PostgreSQL: CREATE INDEX CONCURRENTLY takes a SHARE UPDATE EXCLUSIVE lock. Reads and writes go on. The build takes more time.',
}

const CONCURRENT_INDEX = finding(
  'concurrent_index',
  'info',
  'CREATE INDEX CONCURRENTLY cannot run in a transaction. When it fails, it leaves an INVALID index: drop that index, then try again.',
)

const INDEX_BLOCKS_WRITES = finding(
  'index_blocks_writes',
  'warning',
  'CREATE INDEX with no CONCURRENTLY stops each write to the table for the time of the build. Use CREATE INDEX CONCURRENTLY.',
)

const UNIQUE_CAN_FAIL = finding(
  'unique_can_fail',
  'info',
  'The statement fails when two rows have the same value.',
)

const UNIQUE_ON_OLD_WRITES: Draft['nMinusOne'] = {
  compatible: 'unknown',
  why: 'Old code that writes the same value two times fails. The explainer does not know what the old code writes.',
  rule: 'constraint_on_old_writes',
}

const INDEX_ADDS: Draft['nMinusOne'] = {
  compatible: true,
  why: 'An index that is not unique does not change the result of a query.',
  rule: 'additive_change',
}

/** What the time of an index build does to the writes. */
function indexBuild(dialect: Dialect, concurrently: boolean): ExplainFinding[] {
  if (dialect === 'postgres') return [concurrently ? CONCURRENT_INDEX : INDEX_BLOCKS_WRITES]
  return concurrently ? onlyPostgres(dialect, 'CREATE INDEX CONCURRENTLY') : []
}

function createIndex({ dialect }: Reading, match: RegExpExecArray): Draft {
  const unique = match[1] !== undefined
  const concurrently = match[2] !== undefined
  return {
    kind: 'create_index',
    table: bare(match[3]!),
    locks: lock(dialect, concurrently ? CONCURRENT_INDEX_LOCK : INDEX_LOCK),
    rewrite: noRewrite(
      dialect,
      'index_no_rewrite',
      'The engine reads the table to build the index. It does not write the table again.',
    ),
    reversible: noData('DROP INDEX removes it. It holds no data.'),
    dataLoss: NO_LOSS,
    nMinusOne: unique ? UNIQUE_ON_OLD_WRITES : INDEX_ADDS,
    findings: [
      ...indexBuild(dialect, concurrently),
      ...(unique ? [UNIQUE_CAN_FAIL] : []),
      ...ddlFindings(dialect, false),
    ],
  }
}

const DROP_INDEX_LOCK: PgLock = {
  level: 'ACCESS EXCLUSIVE',
  rule: 'pg_drop_index_access_exclusive',
  why: 'PostgreSQL: DROP INDEX takes an ACCESS EXCLUSIVE lock on the table of the index. The lock is short.',
}

const CONCURRENT_DROP_INDEX_LOCK: PgLock = {
  level: 'SHARE UPDATE EXCLUSIVE',
  rule: 'pg_drop_index_concurrently',
  why: 'PostgreSQL: DROP INDEX CONCURRENTLY takes a SHARE UPDATE EXCLUSIVE lock on the table of the index. Reads and writes go on.',
}

const INDEX_REMOVED = finding(
  'index_removed',
  'info',
  'A query that used the index can be slow after this statement.',
)

function dropIndex({ dialect }: Reading, match: RegExpExecArray): Draft {
  const concurrently = match[1] !== undefined
  return {
    kind: 'drop_index',
    ...tableIn(match[2]),
    locks: lock(dialect, concurrently ? CONCURRENT_DROP_INDEX_LOCK : DROP_INDEX_LOCK),
    rewrite: noRewrite(
      dialect,
      'index_no_rewrite',
      'The statement removes the index. It does not write the table.',
    ),
    reversible: noData(
      'An index holds no data. Make it again from its definition. The build takes time.',
    ),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: true,
      why: 'The result of each query stays the same. A query that used the index can be slow.',
      rule: 'index_is_performance',
    },
    findings: [INDEX_REMOVED, ...ddlFindings(dialect, !concurrently)],
  }
}

/** The text after the name of a new table, when the statement copies rows or a definition. */
const COPIES = /^(?:AS\b|LIKE\b|PARTITION\s+OF\b)|\)\s*AS\s+(?:SELECT|WITH|TABLE|VALUES)\b/i

const REFERENCED_LOCK: PgLock = {
  level: 'SHARE ROW EXCLUSIVE',
  rule: 'pg_add_foreign_key_share_row_exclusive',
  why: 'PostgreSQL: a foreign key takes a SHARE ROW EXCLUSIVE lock on the table that it refers to. A write to that table waits for the short time of the statement.',
}

const NEW_TABLE_LOCK: PgLock = {
  level: 'none',
  rule: 'new_table_no_lock',
  why: 'The table is new. No query uses it, and the statement locks no other table.',
}

/** The lock of a new table: on the tables that it refers to, or on the file of SQLite. */
function createTableLock(dialect: Dialect, temporary: boolean, rest: string): ExplainLocks {
  const references = [...rest.matchAll(new RegExp(`\\bREFERENCES\\s+(${NAME})`, 'gi'))].map(match =>
    bare(match[1]!),
  )
  if (references.length > 0) return lock(dialect, REFERENCED_LOCK, references.join(', '))
  if (dialect === 'sqlite' && !temporary) return lockRecord(SQLITE_WRITE)
  return lock(dialect, NEW_TABLE_LOCK)
}

const NEW_TABLE_FACTS: Facts = {
  rewrite: rule<Tri>(false, 'new_table_no_rows', 'A new table has no rows.'),
  reversible: rule<Tri>(
    true,
    'create_table_reversible',
    'DROP TABLE removes the table. The rows that were written to the new table are lost.',
  ),
  dataLoss: {
    risk: 'none',
    why: 'A new table changes no value that is there.',
    rule: 'add_only',
  },
  nMinusOne: {
    compatible: true,
    why: 'The old code does not use a new table.',
    rule: 'additive_change',
  },
}

/** True for the name of the table that the ledger guard makes on MySQL and SQLite. */
const isGuardTable = (table: string): boolean => /^bdm_guard_/.test(table)

function createTable({ dialect, context }: Reading, match: RegExpExecArray): Draft {
  const temporary = match[1] !== undefined
  const table = bare(match[2]!)
  const rest = match[3]!
  if (COPIES.test(rest)) {
    const why = 'The explainer has no rule for a CREATE TABLE that copies rows or a definition.'
    return { ...unknownDraft(why), table }
  }
  if (temporary) context.temp.add(table)
  if (temporary && isGuardTable(table)) return LEDGER_GUARD(dialect, table)
  return {
    kind: 'create_table',
    table,
    locks: createTableLock(dialect, temporary, rest),
    ...NEW_TABLE_FACTS,
    findings: temporary ? [] : ddlFindings(dialect, false),
  }
}

const TEMPORARY_TABLE = 'The table is a temporary table that this migration made.'

/** A DROP TABLE that has only temporary tables. `rest` is the text after the names. */
function dropTemporary(dialect: Dialect, table: string, rest: string): Draft {
  if (!/^(?:CASCADE|RESTRICT)?$/i.test(rest)) {
    return { ...unknownDraft('The explainer cannot read each name of this DROP TABLE.'), table }
  }
  if (isGuardTable(table)) return LEDGER_GUARD(dialect, table)
  return { ...noEffect(dialect, 'drop_table', 'temporary_table', TEMPORARY_TABLE), table }
}

const ROWS_LOST: RowFacts = {
  reversible: rule<Tri>(
    false,
    'drop_loses_data',
    'The rows of the table are gone. Only a restore from a backup brings them back.',
  ),
  dataLoss: {
    risk: 'high',
    why: 'The statement removes each row of the table.',
    rule: 'drop_loses_data',
  },
}

const DROP_TABLE_LOCK: PgLock = {
  level: 'ACCESS EXCLUSIVE',
  rule: 'pg_drop_table_access_exclusive',
  why: 'PostgreSQL: DROP TABLE takes an ACCESS EXCLUSIVE lock on the table.',
}

const dropLasting = (dialect: Dialect, table: string): Draft => ({
  kind: 'drop_table',
  table,
  locks: lock(dialect, DROP_TABLE_LOCK),
  rewrite: rule<Tri>(
    false,
    'drop_table_no_rewrite',
    'The statement removes the table. It does not write rows.',
  ),
  ...ROWS_LOST,
  nMinusOne: {
    compatible: false,
    why: 'Old code that reads or writes the table fails.',
    rule: 'removal_breaks_old_code',
  },
  findings: ddlFindings(dialect),
})

function dropTable({ s, dialect, context }: Reading, match: RegExpExecArray): Draft {
  const names = splitTop(match[1]!)
  const temporary = names.filter(name => isTemporary(name, context))
  // A later table with the same name is not temporary.
  for (const name of temporary) context.temp.delete(bare(name))
  // The record is for the first table that is not temporary, when the list has one.
  const lasting = names.find(name => !temporary.includes(name))
  return lasting === undefined
    ? dropTemporary(dialect, bare(names[0]!), s.slice(match[0].length).trim())
    : dropLasting(dialect, bare(lasting))
}

const TRUNCATE_LOCK: PgLock = {
  level: 'ACCESS EXCLUSIVE',
  rule: 'pg_truncate_access_exclusive',
  why: 'PostgreSQL: TRUNCATE takes an ACCESS EXCLUSIVE lock on the table.',
}

const truncate = ({ dialect }: Reading, table: string): Draft => ({
  kind: 'truncate',
  table: bare(table),
  locks: lock(dialect, TRUNCATE_LOCK),
  rewrite: rule<Tri>(
    false,
    'truncate_no_copy',
    'The statement removes the rows. It does not copy them.',
  ),
  ...ROWS_LOST,
  nMinusOne: {
    compatible: 'unknown',
    why: 'The old code runs, but each row that it reads is gone. The explainer does not know if the old code needs the rows.',
    rule: 'data_change_depends',
  },
  findings: [DATA_CHANGE, ...ddlFindings(dialect)],
})

function alterTable({ dialect, context }: Reading, match: RegExpExecArray): Draft {
  const table = bare(match[1]!)
  const actions = splitTop(match[2]!)
  return mergeDrafts(
    table,
    actions.map(action => alterAction({ dialect, table, context }, action)),
  )
}

function insert({ s, dialect, context }: Reading, name: string): Draft {
  const table = bare(name)
  const draft = dml(dialect, 'insert', table, s)
  if (!isTemporary(name, context)) return draft
  if (isGuardTable(table)) return LEDGER_GUARD(dialect, table)
  const { locks, dataLoss, nMinusOne } = noEffect(
    dialect,
    'insert',
    'temporary_table',
    TEMPORARY_TABLE,
  )
  return { ...draft, locks, dataLoss, nMinusOne, findings: [] }
}

const SELECT_LOCK: PgLock = {
  level: 'ACCESS SHARE',
  rule: 'pg_select_access_share',
  why: 'PostgreSQL: a SELECT takes an ACCESS SHARE lock. Only an ACCESS EXCLUSIVE lock waits for it.',
}

const SELECT_FOR_UPDATE_LOCK: PgLock = {
  level: 'ROW SHARE',
  rule: 'pg_select_for_update_row_share',
  why: 'PostgreSQL: SELECT ... FOR UPDATE takes a ROW SHARE lock on the table, and it locks the rows that it gives. A write to one of these rows waits.',
}

function select({ s, dialect }: Reading): Draft {
  const forUpdate = /\bFOR\s+(?:NO\s+KEY\s+)?(?:UPDATE|SHARE|KEY\s+SHARE)\b/i.test(s)
  return {
    kind: 'select',
    locks: lock(dialect, forUpdate ? SELECT_FOR_UPDATE_LOCK : SELECT_LOCK),
    ...harmless('read_only', 'A SELECT changes no table.'),
  }
}

/** The rules for a statement. The first one that matches its skeleton gives the draft. */
const STATEMENT_RULES: readonly (readonly [
  RegExp,
  (reading: Reading, match: RegExpExecArray) => Draft,
])[] = [
  [/^DO\b/i, doBlock],
  [TRANSACTION, transaction],
  [
    new RegExp(`^CREATE\\s+(OR\\s+REPLACE\\s+)?(?:FUNCTION|PROCEDURE)\\s+${NAME}`, 'i'),
    (reading, m) => createFunction(reading, m[1] !== undefined),
  ],
  [
    new RegExp(`^DROP\\s+(?:FUNCTION|PROCEDURE)\\s+(?:IF\\s+EXISTS\\s+)?${NAME}`, 'i'),
    dropFunction,
  ],
  [
    new RegExp(
      `^CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?(?:TEMP(?:ORARY)?\\s+)?TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${NAME}\\s+.*?\\bON\\s+(${NAME})`,
      'i',
    ),
    (reading, m) => createTrigger(reading, m[1]!),
  ],
  [
    new RegExp(`^DROP\\s+TRIGGER\\s+(?:IF\\s+EXISTS\\s+)?${NAME}(?:\\s+ON\\s+(${NAME}))?`, 'i'),
    (reading, m) => dropTrigger(reading, m[1]),
  ],
  [
    new RegExp(
      `^CREATE\\s+(UNIQUE\\s+)?(?:FULLTEXT\\s+|SPATIAL\\s+)?INDEX\\s+(CONCURRENTLY\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:${NAME}\\s+)?ON\\s+(?:ONLY\\s+)?(${NAME})`,
      'i',
    ),
    createIndex,
  ],
  [
    new RegExp(
      `^DROP\\s+INDEX\\s+(CONCURRENTLY\\s+)?(?:IF\\s+EXISTS\\s+)?${NAME}(?:\\s+ON\\s+(${NAME}))?`,
      'i',
    ),
    dropIndex,
  ],
  [
    new RegExp(
      `^CREATE\\s+(?:(?:GLOBAL\\s+|LOCAL\\s+)?(TEMP(?:ORARY)?)\\s+|UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${NAME})\\s*(.*)$`,
      'i',
    ),
    createTable,
  ],
  [
    new RegExp(
      `^DROP\\s+(?:TEMPORARY\\s+)?TABLE\\s+(?:IF\\s+EXISTS\\s+)?(${NAME}(?:\\s*,\\s*${NAME})*)`,
      'i',
    ),
    dropTable,
  ],
  [
    new RegExp(`^TRUNCATE\\s+(?:TABLE\\s+)?(?:ONLY\\s+)?(${NAME})`, 'i'),
    (reading, m) => truncate(reading, m[1]!),
  ],
  [
    new RegExp(
      `^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(${NAME})\\s*\\*?\\s+(.+)$`,
      'i',
    ),
    alterTable,
  ],
  [
    new RegExp(`^INSERT\\s+(?:IGNORE\\s+)?(?:OR\\s+\\w+\\s+)?INTO\\s+(${NAME})`, 'i'),
    (reading, m) => insert(reading, m[1]!),
  ],
  [new RegExp(`^REPLACE\\s+INTO\\s+(${NAME})`, 'i'), (reading, m) => insert(reading, m[1]!)],
  [
    new RegExp(`^UPDATE\\s+(?:ONLY\\s+)?(${NAME})\\s.*\\bSET\\b`, 'i'),
    ({ s, dialect }, m) => dml(dialect, 'update', bare(m[1]!), s),
  ],
  [
    new RegExp(`^DELETE\\s+FROM\\s+(?:ONLY\\s+)?(${NAME})`, 'i'),
    ({ s, dialect }, m) => dml(dialect, 'delete', bare(m[1]!), s),
  ],
  // A SELECT ... INTO makes a table.
  [/^SELECT\b(?!.*\bINTO\b)/i, select],
]

/** The record of one statement, with what the statements before it made. */
function explainSql(sql: string, dialect: Dialect, context: Context): Draft {
  const s = skeleton(sql, dialect)
  if (s === '') return unknownDraft('The statement is empty.')
  for (const [pattern, draft] of STATEMENT_RULES) {
    const match = pattern.exec(s)
    if (match) return draft({ sql, s, dialect, context }, match)
  }
  return unknownDraft('The explainer has no rule for this statement.')
}

const finish = (statement: string, draft: Draft, sql?: string): Explanation => ({
  statement,
  ...(sql === undefined ? {} : { sql }),
  kind: draft.kind,
  ...(draft.table === undefined ? {} : { table: draft.table }),
  locks: draft.locks,
  // A copy, because the facts of a rule are one object for each of its records.
  rewrite: { ...draft.rewrite },
  reversible: { ...draft.reversible },
  dataLoss: { ...draft.dataLoss, source: 'rule' },
  nMinusOne: { ...draft.nMinusOne, source: 'rule' },
  findings: draft.findings ?? [],
})

/** The statement with no comment lines before it and no `;` after it. */
const clean = (sql: string): string =>
  sql
    .replace(/^(?:\s*--[^\n]*\n)+/, '')
    .trim()
    .replace(/;\s*$/, '')

/**
 * Explains one SQL statement. The record has `unknown` for each fact that the explainer does
 * not know. A statement that depends on the statements before it (a temporary table, a CHECK
 * that proves NOT NULL) needs `explainMigration`.
 */
export function explainStatement(sql: string, options: ExplainOptions): Explanation {
  return finish(clean(sql), explainSql(sql, options.dialect, newContext()))
}

/* ------------------------------------------------------------------------------------------
 * The text of a migration file
 * ---------------------------------------------------------------------------------------- */

/** A trigger or a routine. Its body can have a `;` after each statement, from BEGIN to END. */
const ROUTINE =
  /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:DEFINER\s*=\s*\S+\s+)?(?:TEMP(?:ORARY)?\s+)?(?:TRIGGER|FUNCTION|PROCEDURE)\b/i

/** The words that can start a statement of a body. After BEGIN, they show that it is a block. */
const BODY_START = new Set(
  `ALTER ANALYZE ATOMIC BEGIN BINLOG CALL CASE CHANGE CHECK CHECKSUM CLOSE COMMIT CREATE
  DEALLOCATE DECLARE DELETE DESCRIBE DO DROP END EXECUTE EXPLAIN FETCH FLUSH FOR GET GRANT
  HANDLER IF INSERT INSTALL ITERATE KILL LEAVE LOAD LOCK LOOP MERGE NOT OPEN OPTIMIZE PREPARE
  PURGE RAISE RELEASE RENAME REPAIR REPEAT REPLACE RESET RESIGNAL RETURN REVOKE ROLLBACK
  SAVEPOINT SELECT SET SHOW SIGNAL START TABLE TRUNCATE UNINSTALL UNLOCK UPDATE USE VALUES
  WHILE WITH XA`.split(/\s+/),
)
/** The words before a name in the head of a routine: `ON begin`, `UPDATE OF a, begin`. */
const BEFORE_NAME =
  /^(?:TRIGGER|FUNCTION|PROCEDURE|EXISTS|OF|ON|FROM|AS|TABLE|FOLLOWS|PRECEDES|RETURNS|SETOF|LANGUAGE|SET|TO|=|,)$/
/** The words before a statement in a body. */
const BEFORE_STATEMENT = /^(?:BEGIN|ATOMIC|THEN|ELSE|DO|LOOP|REPEAT|:)$/

/**
 * The words of a part of a routine, with `?` for each string, quoted name, name after a dot and
 * text in parentheses.
 */
const bodyWords = (part: string): string[] =>
  (
    outside(part.replace(/"[^"]*"|`[^`]*`|\[[^\]]*\]|'\?'/g, ' ? '), ' ? ')
      .replace(/\.\s*[\w$]+/g, ' ? ')
      .match(/[\w$]+|[^\s\w$]/g) ?? []
  ).map(word => word.toUpperCase())

/** True for a BEGIN with a statement or a label after it. It can also be a name. */
const canOpen = (words: string[], i: number): boolean =>
  words[i] === 'BEGIN' && (BODY_START.has(words[i + 1] ?? '') || words[i + 2] === ':')

/** True when the BEGIN at `i` opens a block, and is not a name in the head or in the body. */
function opensBlock(words: string[], i: number, inBody: boolean): boolean {
  const before = words[i - 1] ?? ''
  if (!inBody) return !BEFORE_NAME.test(before)
  return i === 0 || BEFORE_STATEMENT.test(before) || words.slice(0, i).includes('HANDLER')
}

/** True for an END of a block. END IF, END CASE and the others close a statement. */
const isBlockEnd = (words: string[], i: number): boolean =>
  words[i] === 'END' && !/^(?:IF|CASE|LOOP|WHILE|REPEAT|FOR)$/.test(words[i + 1] ?? '')

/**
 * The number of blocks that are open after a part of a routine: the text to its next `;`. `open`
 * is the number before the part, and null for the part with the head of the routine. `begin` and
 * `end` can also be the names of columns, so only a BEGIN with a statement after it opens a
 * block, and only an END at the start of a part, or right after BEGIN, closes one.
 */
function openBlocks(words: string[], open: number | null): number {
  let blocks = open ?? 0
  let inBody = open !== null
  /** True at the start of the part and right after a BEGIN: an END here closes a block. */
  let canClose = true
  for (const i of words.keys()) {
    if (canClose && isBlockEnd(words, i)) blocks = Math.max(0, blocks - 1)
    canClose = canOpen(words, i) && opensBlock(words, i, inBody)
    if (canClose) {
      blocks++
      inBody = true
    }
  }
  return blocks
}

/** The index after a string, a comment or a body that starts at `at`, or `at` for other text. */
function skipQuoted(text: string, at: number, dialect?: Dialect): number {
  const afterComment = commentEnd(text, at, dialect)
  if (afterComment > at) return afterComment
  // With no end, the mark is only a character. So no statement after it is lost.
  const tag = dollarTag(text, at)
  if (tag) return Math.max(at + tag.length, indexAfter(text, tag, at + tag.length))
  if (!/["'`]/.test(text[at]!)) return at
  const end = text[at] === "'" ? stringEnd(text, at, dialect) : nameEnd(text, at, dialect)
  return Math.max(at + 1, end)
}

/** Reads a SQL text one time, and ends a statement at each `;` that is not in a routine. */
class StatementSplitter {
  private readonly out: string[] = []
  private i = 0
  /** The start of the statement, and the start of its part after the last `;`. */
  private start = 0
  private part = 0
  /** For a routine: its blocks that are open, and its first `;`. */
  private open: number | null = null
  private first = -1

  constructor(
    private readonly text: string,
    private readonly dialect?: Dialect,
  ) {}

  split(): string[] {
    const { text } = this
    while (this.i <= text.length) {
      if (this.i < text.length && text[this.i] !== ';') {
        this.i = Math.max(this.i + 1, skipQuoted(text, this.i, this.dialect))
      } else this.endPart()
    }
    return this.out
  }

  /** The end of a part: a `;`, or the end of the text. */
  private endPart(): void {
    const blocks = this.blocksAfter(skeleton(this.text.slice(this.part, this.i), this.dialect))
    if (blocks === 0) this.push(this.i)
    else if (blocks === -1 || this.i === this.text.length) {
      // The body has no end. Its first `;` ends the statement, so that no statement is lost.
      this.push(this.first === -1 ? this.i : this.first)
    } else {
      this.open = blocks
      if (this.first === -1) this.first = this.i
      this.part = ++this.i
    }
  }

  /** The number of blocks that are open after a part, or -1 when the body has no end. */
  private blocksAfter(read: string): number {
    const routine = ROUTINE.test(read)
    if (this.open === null && !routine) return 0
    // A routine has no other routine in it. So a CREATE of one shows that the body has no end.
    if (this.open !== null && routine) return -1
    return openBlocks(bodyWords(read), this.open)
  }

  /** Ends the statement at `end`, and goes on after it. */
  private push(end: number): void {
    const statement = clean(this.text.slice(this.start, end))
    if (skeleton(statement, this.dialect) !== '') this.out.push(statement)
    this.start = this.part = this.i = end + 1
    this.open = null
    this.first = -1
  }
}

/** The statements of a SQL text, at each `;` that is not in a string, a comment or a body. */
const splitStatements = (text: string, dialect?: Dialect): string[] =>
  new StatementSplitter(text, dialect).split()

/** The statements of a SQL file: the mark of the runner and each `;` end a statement. */
const fileStatements = (text: string, dialect?: Dialect): string[] =>
  text.split(STATEMENT_BREAK).flatMap(part => splitStatements(part, dialect))

/** The statements of a SQL file. A `;` in a string, a dollar-quoted body or a trigger body stays. */
export function splitSql(text: string): string[] {
  return fileStatements(text)
}

/** The code with no comments, so that a quote or a parenthesis in a comment does not count. */
function withoutComments(text: string, language: 'python' | 'typescript'): string {
  const comment = language === 'python' ? /^#[^\n]*/ : /^(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)/
  let out = ''
  let i = 0
  while (i < text.length) {
    const char = text[i]!
    if (/["'`]/.test(char)) {
      const end = codeStringEnd(text, i)
      out += text.slice(i, end)
      i = end
      continue
    }
    const found = /[#/]/.test(char) ? comment.exec(text.slice(i)) : null
    if (found) i += found[0].length
    else {
      out += char
      i++
    }
  }
  return out
}

/** The index of the `)` that closes the `(` at `open`. It skips the strings. */
function closeParen(text: string, open: number): number {
  let depth = 0
  let i = open
  while (i < text.length) {
    const char = text[i]!
    if (/["'`]/.test(char)) {
      i = codeStringEnd(text, i)
      continue
    }
    if (/[([{]/.test(char)) depth++
    else if (/[)\]}]/.test(char)) {
      depth--
      if (depth === 0) return i
    }
    i++
  }
  return -1
}

/** The parts of a list of code at the separators that are not in brackets or in a string. */
function codeParts(text: string, separator = ','): string[] {
  const parts: string[] = []
  let start = 0
  let i = 0
  while (i < text.length) {
    const char = text[i]!
    if (/["'`]/.test(char)) i = codeStringEnd(text, i)
    else if (/[([{]/.test(char)) {
      const close = closeParen(text, i)
      i = close === -1 ? text.length : close + 1
    } else {
      if (char === separator) {
        parts.push(text.slice(start, i).trim())
        start = i + 1
      }
      i++
    }
  }
  parts.push(text.slice(start).trim())
  return parts.filter(part => part !== '')
}

const STRING_LITERAL =
  /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\$]|\\.)*`/g

function decode(literal: string): string {
  if (literal.startsWith('"""') || literal.startsWith("'''")) return literal.slice(3, -3)
  if (literal.startsWith('"')) {
    try {
      return JSON.parse(literal) as string
    } catch {
      // Not a JSON string. Read it as the other quotes.
    }
  }
  return literal
    .slice(1, -1)
    .replace(/\\n/g, '\n')
    .replace(/\\(["'`\\])/g, '$1')
}

/**
 * The strings of a code expression, when the expression is only string literals (and a list
 * of them). Null when it has a variable, a call or an interpolation: its SQL is not known.
 */
function literalStrings(expression: string): string[] | null {
  const found = [...expression.matchAll(STRING_LITERAL)]
  const rest = expression.replace(STRING_LITERAL, '').replace(/[\s,[\]()]/g, '')
  if (found.length === 0 || rest !== '') return null
  if (/^[fFrRbB]+["']/.test(expression.trim())) return null
  const out: string[] = []
  let end = 0
  for (const match of found) {
    const text = decode(match[0])
    // Ruby and Python join two strings that have only a space between them.
    const joined = out.length > 0 && expression.slice(end, match.index).trim() === ''
    if (joined) out[out.length - 1] += text
    else out.push(text)
    end = match.index + match[0].length
  }
  return out
}

/** One part of a migration file: SQL, or a call that the explainer cannot read. */
type Piece =
  | { type: 'sql'; statement: string; sql: string; adjust?: (draft: Draft) => Draft }
  | { type: 'draft'; statement: string; draft: (dialect: Dialect) => Draft }
  | { type: 'unknown'; statement: string; why: string }

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The record of a file whose up direction the explainer cannot read. */
const unreadFile = (text: string, why: string): Piece => ({
  type: 'unknown',
  statement: oneLine(text).slice(0, 200),
  why,
})

const NO_UP_STEP = 'The file has no up step that the explainer can find.'

const sqlPieces = (text: string, dialect: Dialect): Piece[] =>
  fileStatements(text, dialect).map(sql => ({ type: 'sql', statement: sql, sql }))

/** A string argument of code: SQL when it is a literal, and unknown for the rest. */
function codeSql(call: string, expression: string, dialect: Dialect): Piece[] {
  const strings = literalStrings(expression)
  if (!strings) {
    return [
      {
        type: 'unknown',
        statement: oneLine(call),
        why: 'The SQL of this call is not a string literal. The explainer does not run code.',
      },
    ]
  }
  return strings.flatMap(text => sqlPieces(text, dialect))
}

const q = (name: string): string => `"${name.replaceAll('"', '""')}"`

const rubyName = (arg: string | undefined): string | null => {
  const m = /^(?::(\w+)|"(\w+)"|'(\w+)')$/.exec(arg?.trim() ?? '')
  return m ? (m[1] ?? m[2] ?? m[3])! : null
}

/** A key and a value of the options of a Ruby call: `a: 1`, `:a => 1`, `"a" => 1` or `"a": 1`. */
const RUBY_OPTION = /^(?:(\w+):(?!:)|:(\w+)\s*=>|(["'])(\w+)\3\s*(?:=>|:))\s*(.+)$/

const rubyOption = (args: string[], name: string): string | undefined => {
  for (const arg of args) {
    const m = RUBY_OPTION.exec(arg)
    if (m && (m[1] ?? m[2] ?? m[4]) === name) return m[5]
  }
  return undefined
}

/** True when the arguments after the first `count` are options with a key: not `**options`. */
const onlyOptions = (args: string[], count: number): boolean =>
  args.slice(count).every(arg => RUBY_OPTION.test(arg))

const LITERAL_VALUE = /^(?:-?\d+(?:\.\d+)?|true|false|True|False|"[^"#]*"|'[^']*')$/

/** A default of Ruby or Python as SQL: a literal stays a literal, the rest is an expression. */
const sqlDefault = (value: string): string => {
  if (!LITERAL_VALUE.test(value)) return 'DEFAULT (expression())'
  if (/^["']/.test(value)) return `DEFAULT '${value.slice(1, -1).replaceAll("'", "''")}'`
  return `DEFAULT ${value.toLowerCase()}`
}

const RAILS_IGNORE =
  /^(?:#.*|end|reversible do \|\w+\||\w+\.up do|benchdog_safety_assured do|safety_assured do|safety_assured \{|\}|disable_ddl_transaction!|private|)$/

/** The first line of the up step of a Rails migration, and the code after the name on that line. */
const RAILS_STEP = /^def\s+(?:self\.)?(?:up|change)\b(?:\s*\(\s*\))?[\s;]*(?:#.*)?(.*)$/

/** False for a line with a `;` that is not in a string, and for a call that goes on after it. */
const isOneCall = (line: string): boolean =>
  codeParts(line, ';')[0] === line && !/[,\\]$/.test(line)

const NOT_ONE_CALL =
  'The explainer reads one full call on each line of a Rails migration. A person must read this line.'
const NO_CALL_END = 'The explainer cannot find the end of this call. It did not read the rest.'

/** The NOT NULL and the DEFAULT of a new column, or null when the options are not literals. */
function railsColumnOptions(args: string[]): string | null {
  const nullable = rubyOption(args, 'null') ?? 'true'
  if (!onlyOptions(args, 3) || !/^(?:true|false)$/.test(nullable)) return null
  const value = rubyOption(args, 'default')
  const notNull = nullable === 'false' ? ' NOT NULL' : ''
  return value === undefined || value === 'nil' ? notNull : `${notNull} ${sqlDefault(value)}`
}

function railsAddColumn(table: string, args: string[]): string | null {
  const column = rubyName(args[1])
  const type = rubyName(args[2])
  const options = railsColumnOptions(args)
  if (!column || !type || options === null) return null
  return `ALTER TABLE ${q(table)} ADD COLUMN ${q(column)} ${type}${options}`
}

/** The name of the option `name` of a call, when it is a plain string. */
function railsName(args: string[]): string | null {
  const option = rubyOption(args, 'name')
  return option && /^"\w+"$/.test(option) ? q(option.slice(1, -1)) : null
}

function railsAddCheck(table: string, args: string[]): string | null {
  const condition = args[1] ?? ''
  if (!/^"[^"#]*"$/.test(condition) || !onlyOptions(args, 2)) return null
  const name = railsName(args)
  const constraint = name ? `CONSTRAINT ${name} ` : ''
  const valid = rubyOption(args, 'validate') === 'false' ? ' NOT VALID' : ''
  return `ALTER TABLE ${q(table)} ADD ${constraint}CHECK (${condition.slice(1, -1)})${valid}`
}

/** With `force` it also drops the table that is there. That stays unknown. */
const railsCreateTable = (table: string, args: string[]): string | null =>
  onlyOptions(args, 1) && !rubyOption(args, 'force') ? `CREATE TABLE ${q(table)} ()` : null

function railsChangeNull(table: string, args: string[]): string | null {
  const column = rubyName(args[1])
  // A fourth argument also changes the rows that have NULL.
  if (!column || args.length !== 3 || !/^(?:true|false)$/.test(args[2]!)) return null
  return `ALTER TABLE ${q(table)} ALTER COLUMN ${q(column)} ${args[2] === 'false' ? 'SET' : 'DROP'} NOT NULL`
}

type RailsCall = (table: string, args: string[]) => string | null

/** A call that changes one thing of the table, when the explainer knows the name of it. */
const railsChange =
  (action: string, nameOf: (args: string[]) => string | null): RailsCall =>
  (table, args) => {
    const name = nameOf(args)
    return name ? `ALTER TABLE ${q(table)} ${action} ${name}` : null
  }

/** The SQL of each call of the Rails migration DSL that the explainer knows. */
const RAILS_CALLS = new Map<string, RailsCall>([
  ['create_table', railsCreateTable],
  ['drop_table', table => `DROP TABLE ${q(table)}`],
  ['add_column', railsAddColumn],
  [
    'remove_column',
    railsChange('DROP COLUMN', args => {
      const column = rubyName(args[1])
      return column && q(column)
    }),
  ],
  ['change_column_null', railsChangeNull],
  ['add_check_constraint', railsAddCheck],
  ['validate_check_constraint', railsChange('VALIDATE CONSTRAINT', railsName)],
  ['remove_check_constraint', railsChange('DROP CONSTRAINT', railsName)],
])

/** The SQL of a call of the Rails migration DSL, or null when the explainer has no rule for it. */
function railsSql(method: string, args: string[]): string | null {
  const table = rubyName(args[0])
  return table ? (RAILS_CALLS.get(method)?.(table, args) ?? null) : null
}

const indentOf = (line: string): number => line.length - line.trimStart().length

/** The line where the heredoc that starts on line `at` ends, or `at` when there is none. */
function heredocEnd(lines: string[], at: number): number {
  const code = lines[at]!.replace(/#(?!\{).*$/, '')
  const tag = /<<[~-]?(["']?)([A-Z]\w*)\1/.exec(code)?.[2]
  const end = tag ? lines.findIndex((line, i) => i > at && line.trim() === tag) : -1
  return end === -1 ? at : end
}

/**
 * The line of the `end` of the block that starts on line `from`: the next line of code whose
 * indent is not larger. It gives `lines.length` when that line is not an `end` with the same
 * indent, so that no line after the block is lost.
 */
function blockEnd(lines: string[], from: number): number {
  const indent = indentOf(lines[from]!)
  for (let i = from + 1; i < lines.length; i = heredocEnd(lines, i) + 1) {
    const line = lines[i]!
    if (/^\s*(?:#|$)/.test(line) || indentOf(line) > indent) continue
    return indentOf(line) === indent && /^\s*end\s*(?:#|$)/.test(line) ? i : lines.length
  }
  return lines.length
}

const NO_RAILS_RULE = 'The explainer has no rule for this call of the Rails migration DSL.'

/** The calls of the ledger that the compiler writes in a contract migration. */
const LEDGER_CALLS: readonly (readonly [RegExp, (dialect: Dialect) => Draft])[] = [
  [/^Benchdog::Migrate\.guard!\(/, dialect => LEDGER_GUARD(dialect)],
  [/^Benchdog::Migrate\.contracted!\(/, LEDGER_UPDATE],
]

/** Reads the lines of a Rails migration: the `up` or the `change` method. */
class RailsReader {
  private readonly pieces: Piece[] = []
  private readonly lines: string[]
  private i = 0
  private found = false
  private inBody = false

  constructor(
    private readonly text: string,
    private readonly dialect: Dialect,
  ) {
    this.lines = text.split('\n')
  }

  read(): Piece[] {
    while (this.i < this.lines.length) this.line(this.lines[this.i]!.trim())
    return this.found ? this.pieces : [unreadFile(this.text, NO_UP_STEP)]
  }

  private line(line: string): void {
    const step = RAILS_STEP.exec(line)
    if (step) this.startStep(line, step[1]!)
    else if (/^def\s+\w+/.test(line) || line === 'private') this.inBody = false
    else if (this.inBody && !RAILS_IGNORE.test(line)) return this.body(line)
    this.i++
  }

  private startStep(line: string, code: string): void {
    this.found = this.inBody = true
    if (code) this.unknown(line, NOT_ONE_CALL)
  }

  /** A line of code of the up step. */
  private body(line: string): void {
    if (!isOneCall(line)) {
      this.unknown(line, NOT_ONE_CALL)
      this.i++
    } else if (!this.downBlock(line) && !this.execute(line) && !this.ledgerCall(line)) {
      this.dslCall(line)
    }
  }

  private unknown(statement: string, why: string): void {
    this.pieces.push({ type: 'unknown', statement, why })
  }

  /** Skips the block of the down direction. */
  private downBlock(line: string): boolean {
    if (!/^\w+\.down do\s*(?:#.*)?$/.test(line)) return false
    const end = blockEnd(this.lines, this.i)
    if (end === this.lines.length) return false
    this.i = end + 1
    return true
  }

  private execute(line: string): boolean {
    const heredoc = /^execute\(?\s*<<[~-]?(['"]?)(\w+)['"]?\)?$/.exec(line)
    if (heredoc) {
      this.heredoc(line, heredoc[1]!, heredoc[2]!)
      return true
    }
    const value = /^execute[\s(]+(.+?)\)?$/.exec(line)?.[1]
    if (value === undefined) return false
    // A Ruby string in double quotes can have an interpolation.
    const expression = value.includes('#{') ? 'interpolation' : value
    this.pieces.push(...codeSql(line, expression, this.dialect))
    this.i++
    return true
  }

  /** The lines to the tag are the SQL. With no tag, they are all the lines. */
  private heredoc(line: string, quote: string, tag: string): void {
    const end = this.lines.findIndex((other, i) => i > this.i && other.trim() === tag)
    const last = end === -1 ? this.lines.length : end
    const sql = this.lines.slice(this.i + 1, last).join('\n')
    // Only a heredoc in single quotes keeps `#{` as text.
    const open = quote !== "'" && sql.includes('#{')
    const pieces = open
      ? codeSql(`${line}\n${sql}`, 'interpolation', this.dialect)
      : sqlPieces(sql, this.dialect)
    this.pieces.push(...pieces)
    this.i = last + 1
  }

  private ledgerCall(line: string): boolean {
    const draft = LEDGER_CALLS.find(([call]) => call.test(line))?.[1]
    if (!draft) return false
    this.pieces.push({ type: 'draft', statement: line, draft })
    this.i++
    return true
  }

  private dslCall(line: string): void {
    const call = /^(\w+)[\s(]+(.*?)\)?(\s+do\s*\|\w+\|)?$/.exec(line)
    // The block of create_table has the columns. The explainer needs only the table.
    const end = call?.[3] ? blockEnd(this.lines, this.i) : this.i
    // With no end of the block, the lines after this one can be a part of the step.
    const hasEnd = end < this.lines.length
    const last = hasEnd ? end : this.i
    const sql = call && hasEnd ? railsSql(call[1]!, codeParts(call[2]!)) : null
    const statement = oneLine(this.lines.slice(this.i, last + 1).join('\n'))
    if (sql) this.pieces.push({ type: 'sql', statement, sql })
    else this.unknown(statement, NO_RAILS_RULE)
    this.i = last + 1
  }
}

/** The parts of a Rails migration: the `up` or the `change` method. */
const railsPieces = (text: string, dialect: Dialect): Piece[] =>
  new RailsReader(text, dialect).read()

/** The value of a keyword argument of a Python call, as text. */
const pyArg = (args: string[], name: string): string | undefined => {
  for (const arg of args) {
    const m = new RegExp(`^${name}\\s*=\\s*([\\s\\S]+)$`).exec(arg.trim())
    if (m) return m[1]!.trim()
  }
  return undefined
}

const pyString = (value: string | undefined): string | null => {
  const m = /^(?:"(\w+)"|'(\w+)')$/.exec(value ?? '')
  return m ? (m[1] ?? m[2])! : null
}

const DJANGO_MODEL_NAME = finding(
  'django_model_name',
  'info',
  'The table of the record is the name of the Django model. The table in the database has the label of the app before it, or the db_table of the model.',
)

/** One operation of a Django migration: a call, or code that is not a call of an operation. */
type Operation = { name: string; call: string; inner: string } | { other: string; why?: string }

/** The index of the end of a Python expression: the end of the line, outside its brackets. */
function expressionEnd(text: string, from: number): number {
  let i = from
  while (i < text.length && !/[\n;)\]}]/.test(text[i]!)) {
    const char = text[i]!
    if (/["']/.test(char)) i = codeStringEnd(text, i)
    else if (/[([{]/.test(char)) {
      const close = closeParen(text, i)
      i = close === -1 ? text.length : close + 1
    } else i += char === '\\' ? 2 : 1
  }
  return Math.min(i, text.length)
}

/** Calls `read` for each name of a Python text that is not in a string. It gives the next index. */
function eachName(text: string, read: (name: string, at: number, end: number) => number): void {
  const pattern = /[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/y
  let i = 0
  while (i < text.length) {
    if (/["']/.test(text[i]!)) {
      i = codeStringEnd(text, i)
      continue
    }
    pattern.lastIndex = i
    const name = pattern.exec(text)?.[0]
    i = name === undefined ? i + 1 : read(name, i, i + name.length)
  }
}

interface Call {
  call: string
  inner: string
  next: number
}

/** The call of a name: its text, what is in its parentheses, and the index after it. */
function callOf(text: string, at: number, end: number): Call | 'no call' | 'no end' {
  const open = end + /^\s*/.exec(text.slice(end))![0].length
  if (text[open] !== '(') return 'no call'
  const close = closeParen(text, open)
  if (close === -1) return 'no end'
  return { call: text.slice(at, close + 1), inner: text.slice(open + 1, close), next: close + 1 }
}
/** The name of the operation of `migrations.X`, for example `RunSQL`. */
const operationName = (name: string): string | undefined => {
  const found = /(?:^|\.)migrations\.([A-Z]\w+)$/.exec(name)?.[1]
  return found === 'Migration' ? undefined : found
}

/** Code that is not a call of an operation, and each call of `migrations.X` that is in it. */
function otherCode(text: string): Operation[] {
  const out: Operation[] = [{ other: text }]
  eachName(text, (name, at, end) => {
    const operation = operationName(name)
    const found = operation === undefined ? 'no call' : callOf(text, at, end)
    if (operation === undefined || typeof found === 'string') return end
    out.push({ name: operation, call: found.call, inner: found.inner })
    return found.next
  })
  return out
}

/** One item of a list of operations. */
function listedOperation(part: string): Operation[] {
  const m = /^(?:migrations\.)?([A-Z]\w+)\s*\(/.exec(part)
  if (!m || closeParen(part, m[0].length - 1) !== part.length - 1) return otherCode(part)
  return [{ name: m[1]!, call: part, inner: part.slice(m[0].length, -1) }]
}

/**
 * The operations of an expression that gives a list, for example `[...] + more`. `known` is true
 * when the file gave the value of the name `operations` before the expression.
 */
function listedOperations(expression: string, known = false): Operation[] {
  return codeParts(expression, '+').flatMap(part => {
    if (known && part === 'operations') return []
    const close = part.startsWith('[') ? closeParen(part, 0) : -1
    if (close === -1) return otherCode(part)
    const rest = part.slice(close + 1).trim()
    return [
      ...codeParts(part.slice(1, close)).flatMap(listedOperation),
      ...(rest === '' ? [] : otherCode(rest)),
    ]
  })
}

/** The methods of a list that add no item to it. */
const ADDS_NOTHING = /^(?:pop|remove|clear|sort|reverse|index|count|copy)$/

/** The operations that a call of a method of the list `operations` adds. */
function addedOperations(method: string, { call, inner }: Call): Operation[] {
  const args = codeParts(inner)
  if (method === 'append' && args.length === 1) return listedOperation(args[0]!)
  if (method === 'insert' && args.length === 2) return listedOperation(args[1]!)
  if (method === 'extend') return listedOperations(inner)
  return ADDS_NOTHING.test(method) ? [] : otherCode(call)
}

const NO_OPERATIONS = 'The file has no list `operations` that the explainer can read.'

/** True when only spaces are before `at` on its line. */
const atLineStart = (text: string, at: number): boolean =>
  text.slice(text.lastIndexOf('\n', at - 1) + 1, at).trim() === ''

/** Reads the text of a Django migration, and keeps each operation in the order of the file. */
class OperationReader {
  private readonly out: Operation[] = []
  /** True when the file gave the value of the list `operations`. */
  private known = false

  constructor(private readonly text: string) {}

  read(): Operation[] {
    eachName(this.text, (name, at, end) => this.name(name, at, end))
    if (!this.known) this.out.push({ other: this.text.slice(0, 200), why: NO_OPERATIONS })
    return this.out
  }

  /** One name of the text. It gives the index of the text that it did not read. */
  private name(name: string, at: number, end: number): number {
    if (/^(?:from|import)$/.test(name)) {
      return atLineStart(this.text, at) ? expressionEnd(this.text, end) : end
    }
    const method = /(?:^|\.)operations\.(\w+)$/.exec(name)?.[1]
    if (method !== undefined || operationName(name) !== undefined) {
      return this.call(name, at, end, method)
    }
    return /(?:^|\.)operations$/.test(name) ? this.assignment(name, at, end) : end
  }

  /** A call of `migrations.X`, or of the method `method` of the list. */
  private call(name: string, at: number, end: number, method: string | undefined): number {
    const found = callOf(this.text, at, end)
    if (found === 'no call') return end
    if (found === 'no end') {
      // The record has the rest of the file.
      this.out.push({ other: this.text.slice(at) })
      this.known = true
      return this.text.length
    }
    const operation = operationName(name)
    if (operation !== undefined) {
      this.out.push({ name: operation, call: found.call, inner: found.inner })
    } else {
      const added = addedOperations(method!, found)
      if (added.length > 0) this.add(name, added)
    }
    return found.next
  }

  /** `operations = `, `operations: list = `, `operations += ` and `operations[0:0] = `. */
  private assignment(name: string, at: number, end: number): number {
    const { text } = this
    const slice = /^[ \t]*\[/.exec(text.slice(end))
    const sliceEnd = slice ? closeParen(text, end + slice[0].length - 1) + 1 : 0
    const target = sliceEnd === 0 ? end : sliceEnd
    const pattern = atLineStart(text, at) ? /^[ \t]*(?::[^=\n]+)?(\+?)=(?!=)/ : /^[ \t]*(\+?)=(?!=)/
    const assign = pattern.exec(text.slice(target))
    if (!assign) return end
    const from = target + assign[0].length
    const stop = expressionEnd(text, from)
    const operations = listedOperations(text.slice(from, stop), this.known)
    if (assign[1] === '' && sliceEnd === 0) this.set(operations)
    else this.add(name, operations)
    return stop
  }

  private set(operations: Operation[]): void {
    this.out.push(...operations)
    this.known = true
  }

  /** Adds operations to the list. */
  private add(name: string, operations: Operation[]): void {
    // The list has a value that this file does not show.
    if (!this.known) this.out.push({ other: name })
    this.set(operations)
  }
}

/**
 * The operations of a migration file, in the order of the file: each item that the file puts in
 * the list `operations`, and each other call of `migrations.X`. A file with no such list also has
 * a record that says it.
 */
const djangoOperations = (text: string): Operation[] => new OperationReader(text).read()

/** The parts of the operations of a Django migration, in the order of the file. */
function djangoPieces(source: string, dialect: Dialect): Piece[] {
  const text = withoutComments(source, 'python')
  return operationPieces(djangoOperations(text), text, dialect)
}

const operationPieces = (operations: Operation[], text: string, dialect: Dialect): Piece[] =>
  operations.flatMap(operation =>
    'other' in operation ? [otherPiece(operation)] : callPieces(operation, text, dialect),
  )

const otherPiece = ({ other, why }: { other: string; why?: string }): Piece => ({
  type: 'unknown',
  statement: oneLine(other),
  why:
    why ??
    'This is not a call of a Django operation that the explainer knows. It does not run code.',
})

/** A call of an operation of Django, and the file that it is in. */
interface DjangoCall {
  name: string
  call: string
  args: string[]
  /** The call on one line, for the record. */
  statement: string
  text: string
  dialect: Dialect
}

const unknownCall = ({ statement }: DjangoCall, why: string): Piece => ({
  type: 'unknown',
  statement,
  why,
})

const noDjangoRule = (call: DjangoCall): Piece =>
  unknownCall(
    call,
    `The explainer has no rule for migrations.${call.name}. The SQL depends on the state of the models.`,
  )

/** Only the database operations change the database. */
function separateOperations({ args, text, dialect }: DjangoCall): Piece[] {
  const database =
    pyArg(args, 'database_operations') ?? args.find(arg => !/^\w+\s*=(?!=)/.test(arg))
  if (!database || database === 'None') return []
  return operationPieces(listedOperations(database), text, dialect)
}

function runSql(operation: DjangoCall): Piece[] {
  const { call, args, dialect } = operation
  const first = args[0] && !/^\w+\s*=/.test(args[0]) ? args[0] : undefined
  const sql = pyArg(args, 'sql') ?? first
  return sql
    ? codeSql(call, sql, dialect)
    : [unknownCall(operation, 'The call has no SQL argument.')]
}

/** RunPython runs code. The explainer knows only the two functions that the compiler writes. */
function runPython(call: DjangoCall): Piece[] {
  const { args, text, statement } = call
  const fn = args[0]?.trim()
  if (fn === 'check_ledger' && /\bguard\(/.test(text)) {
    return [{ type: 'draft', statement, draft: dialect => LEDGER_GUARD(dialect) }]
  }
  if (fn === 'mark_contracted' && /\bcontracted\(/.test(text)) {
    return [{ type: 'draft', statement, draft: LEDGER_UPDATE }]
  }
  return [unknownCall(call, 'RunPython runs code. The explainer does not read the code.')]
}

/** The field of an AddField, with the text of each option that changes the SQL. */
interface DjangoField {
  type: string
  nullable: boolean
  value: string | undefined
  dbDefault: string | undefined
}

function djangoField(definition: string): DjangoField | null {
  const type = /^models\.(\w+)/.exec(definition)?.[1]
  if (!type) return null
  const open = definition.indexOf('(')
  const options =
    open === -1 ? [] : codeParts(definition.slice(open + 1, closeParen(definition, open)))
  return {
    type,
    nullable: pyArg(options, 'null') === 'True',
    value: pyArg(options, 'default'),
    dbDefault: pyArg(options, 'db_default'),
  }
}

const DEFAULT_NOT_IN_DATABASE: Draft['nMinusOne'] = {
  compatible: false,
  why: 'Django uses `default` to fill the rows, then it removes the default from the database. The old code does not write the column, so each INSERT of the old code fails. Use `db_default` (Django 5.0) or a nullable column.',
  rule: 'django_default_not_in_database',
}

/** The SQL of a call, with the finding about the name of its table. */
const modelPiece = (statement: string, sql: string, facts: Partial<Draft> = {}): Piece => ({
  type: 'sql',
  statement,
  sql,
  adjust: draft => ({
    ...draft,
    ...facts,
    findings: [...(draft.findings ?? []), DJANGO_MODEL_NAME],
  }),
})

/** The names of the model and of the field, when they are literals. */
const modelAndName = (args: string[]): [string | null, string | null] => [
  pyString(pyArg(args, 'model_name')),
  pyString(pyArg(args, 'name')),
]

/** An operation on one field. Without the two names, the explainer has no rule for it. */
const onField =
  (read: (call: DjangoCall, model: string, name: string) => Piece) =>
  (call: DjangoCall): Piece[] => {
    const [model, name] = modelAndName(call.args)
    return [model && name ? read(call, model, name) : noDjangoRule(call)]
  }

/** An operation on one model. Without its name, the explainer has no rule for it. */
const onModel =
  (read: (call: DjangoCall, name: string) => Piece) =>
  (call: DjangoCall): Piece[] => {
    const [, name] = modelAndName(call.args)
    return [name ? read(call, name) : noDjangoRule(call)]
  }

/** The definition of the new column in SQL. */
function fieldSql({ type, nullable, value, dbDefault }: DjangoField): string {
  const initial = dbDefault ?? value
  const notNull = nullable ? '' : ' NOT NULL'
  return `${type}${notNull}${initial === undefined ? '' : ` ${sqlDefault(initial)}`}`
}

/** True for a NOT NULL column whose default is only in the code of the app. */
const needsAppDefault = ({ nullable, value, dbDefault }: DjangoField): boolean =>
  !nullable && value !== undefined && dbDefault === undefined

const addField = onField((call, model, name) => {
  const field = djangoField(pyArg(call.args, 'field') ?? '')
  if (!field) return unknownCall(call, 'The explainer cannot read the field of this AddField.')
  const sql = `ALTER TABLE ${q(model)} ADD COLUMN ${q(name)} ${fieldSql(field)}`
  const facts = needsAppDefault(field) ? { nMinusOne: DEFAULT_NOT_IN_DATABASE } : {}
  return modelPiece(call.statement, sql, facts)
})

const removeField = onField(({ statement }, model, name) =>
  modelPiece(statement, `ALTER TABLE ${q(model)} DROP COLUMN ${q(name)}`),
)

const createModel = onModel((_call, name) =>
  modelPiece(
    `migrations.CreateModel(name="${name}", ...)`,
    `CREATE TABLE ${q(name.toLowerCase())} ()`,
  ),
)

const deleteModel = onModel(({ statement }, name) =>
  modelPiece(statement, `DROP TABLE ${q(name.toLowerCase())}`),
)

/** The reader of each operation of Django that the explainer knows. */
const DJANGO_CALLS = new Map<string, (call: DjangoCall) => Piece[]>([
  ['SeparateDatabaseAndState', separateOperations],
  ['RunSQL', runSql],
  ['RunPython', runPython],
  ['AddField', addField],
  ['RemoveField', removeField],
  ['CreateModel', createModel],
  ['DeleteModel', deleteModel],
])

function callPieces(
  { name, call, inner }: { name: string; call: string; inner: string },
  text: string,
  dialect: Dialect,
): Piece[] {
  const operation = { name, call, args: codeParts(inner), statement: oneLine(call), text, dialect }
  return DJANGO_CALLS.get(name)?.(operation) ?? [noDjangoRule(operation)]
}

/** The start of the receiver of a call at `at`: `meta.tables["a"]` for the call `].drop(`. */
function receiverStart(text: string, at: number): number {
  let start = at
  if (/[)\].]/.test(text[at]!) || text[at - 1] === '.')
    while (start > 0 && /\S/.test(text[start - 1]!)) start--
  return start
}

/** How the explainer finds the up step and its calls in the code of a migrator. */
interface CodeFormat {
  language: 'python' | 'typescript'
  up: RegExp
  down: RegExp
  /** The text after the name of an up step that does nothing. */
  empty: RegExp
  /** Each call that can change the database. A call that ends with `(` has its end in the code. */
  calls: RegExp
}

const CODE_FORMATS: Record<'kysely' | 'alembic', CodeFormat> = {
  kysely: {
    language: 'typescript',
    up: /export\s+(?:async\s+)?function\s+up\b|export\s+const\s+up\b/,
    down: /export\s+(?:async\s+)?function\s+down\b|export\s+const\s+down\b/,
    empty: /^[^{]*\{\s*\}[\s;]*$/,
    // An executeQuery of `sql` has the SQL in it, so the next match reads it.
    calls:
      /\bsql\s*\.\s*raw\s*(?:<[^()]*>\s*)?\(|(?:(?:\b\w+|\))\s*)?[?!]?\.\s*executeQuery\s*(?:<[^()]*>\s*)?\((?!\s*sql\s*(?:\.\s*raw\b|[<`]))|\bsql\s*(?:<[^`]*>\s*)?`|(?:\b\w+|\))\s*\.\s*(?:schema|insertInto|updateTable|deleteFrom|mergeInto|replaceInto)\b[^\n]*/g,
  },
  alembic: {
    language: 'python',
    up: /^def\s+upgrade\b/m,
    down: /^def\s+downgrade\b/m,
    // One text in quotes to the last quotes: a pattern for each text is slow on many quotes.
    empty: /^[^:]*:(?:\s|\bpass\b|\.\.\.)*(?:"""[\s\S]*"""(?:\s|\bpass\b|\.\.\.)*)?$/,
    calls:
      /(?:\bop\.get_bind\s*\(\s*\)|\b\w+|[)\]])[\s\\]*\.\s*(?:exec_driver_sql|execute|drop|drop_all)\s*\(|\bop\.(?!get_bind\b|get_context\b|execute\b)\w+\s*\(/g,
  },
}

/** The calls whose first argument is SQL. */
const SQL_ARGUMENT = /^sql\b|executeQuery[^(]*\($|exec_driver_sql|\.\s*execute\s*\($/

/** The code of the up step, or null when the file has none. */
function upStep(text: string, { up, down }: CodeFormat): string | null {
  const from = up.exec(text)
  if (!from) return null
  const afterStart = text.slice(from.index + from[0].length)
  // The up step can come after the down step.
  const to = down.exec(afterStart)
  return to ? afterStart.slice(0, to.index) : afterStart
}

/** The parts of the call whose `(` is at `open`. `at` is the start of the match. */
function codeCall(
  body: string,
  { at, open, close }: { at: number; open: number; close: number },
  dialect: Dialect,
): Piece[] {
  const call = body.slice(receiverStart(body, at), close + 1)
  if (SQL_ARGUMENT.test(body.slice(at, open + 1))) {
    return codeSql(call, codeParts(body.slice(open + 1, close))[0] ?? '', dialect)
  }
  const why = 'The explainer has no rule for this call of the Alembic operations.'
  return [{ type: 'unknown', statement: oneLine(call), why }]
}

/** The calls of the up step that can change the database. */
function codeCalls(body: string, format: CodeFormat, dialect: Dialect): Piece[] {
  const pieces: Piece[] = []
  const unknown = (statement: string, why: string): void => {
    pieces.push({ type: 'unknown', statement: oneLine(statement), why })
  }
  // A copy, because the pattern keeps the index of its last match.
  const pattern = new RegExp(format.calls)
  let m: RegExpExecArray | null
  while ((m = pattern.exec(body))) {
    const found = m[0]
    if (!found.endsWith('(')) {
      unknown(found, NO_QUERY_BUILDER)
      continue
    }
    const open = m.index + found.length - 1
    const close = closeParen(body, open)
    if (close === -1) {
      unknown(found, NO_CALL_END)
      break
    }
    pieces.push(...codeCall(body, { at: m.index, open, close }, dialect))
    pattern.lastIndex = close + 1
  }
  return pieces
}

const NO_QUERY_BUILDER =
  'The explainer reads only the sql.raw calls of a Kysely migration. It does not build the SQL of the query builder.'

/** The SQL calls of a Kysely or an Alembic migration that the compiler writes. */
function codePieces(source: string, format: CodeFormat, dialect: Dialect): Piece[] {
  const text = withoutComments(source, format.language)
  const body = upStep(text, format)
  if (body === null) return [unreadFile(text, NO_UP_STEP)]
  const pieces = codeCalls(body, format, dialect)
  if (pieces.length > 0 || format.empty.test(body)) return pieces
  return [unreadFile(body, 'The up step has no call that the explainer can read.')]
}

/** How the explainer reads a file of each format. */
const READERS: Record<
  Exclude<ExplainFormat, 'statements'>,
  (text: string, dialect: Dialect) => Piece[]
> = {
  sql: sqlPieces,
  rails: railsPieces,
  django: djangoPieces,
  kysely: (text, dialect) => codePieces(text, CODE_FORMATS.kysely, dialect),
  alembic: (text, dialect) => codePieces(text, CODE_FORMATS.alembic, dialect),
}

/** The text that shows the format of a file. The first one that matches gives the format. */
const FORMAT_MARKS: readonly (readonly [RegExp, keyof typeof READERS])[] = [
  [/ActiveRecord::Migration/, 'rails'],
  [/\bmigrations\.Migration\b/, 'django'],
  [/^from alembic import|^def upgrade\(/m, 'alembic'],
  [/from ['"]kysely['"]|Kysely</, 'kysely'],
]

const hasReader = (name: string): name is keyof typeof READERS => Object.hasOwn(READERS, name)

function formatOf(
  text: string,
  migrator: ExplainMigrationOptions['migrator'],
): keyof typeof READERS {
  if (migrator === undefined) return FORMAT_MARKS.find(([mark]) => mark.test(text))?.[1] ?? 'sql'
  // The other migrators run SQL files.
  return hasReader(migrator) ? migrator : 'sql'
}

/** The findings of the lint rules, for the formats that have them. */
function lintFindings(text: string, format: ExplainFormat): ExplainFinding[] {
  if (format !== 'rails' && format !== 'django') return []
  return lintMigration(text, format).findings.map(({ code, message, allowed }) => ({
    code,
    severity: allowed ? 'info' : 'error',
    message: allowed ? `${message} A benchdog:allow comment permits it.` : message,
    source: 'lint',
    rule: code,
  }))
}

/** The record of one part of a migration. */
function pieceRecord(piece: Piece, dialect: Dialect, context: Context): Explanation {
  const { statement } = piece
  if (piece.type === 'unknown') return finish(statement, unknownDraft(piece.why))
  if (piece.type === 'draft') return finish(statement, piece.draft(dialect))
  const { sql, adjust = draft => draft } = piece
  const isSql = statement === sql || statement === clean(sql)
  const draft = adjust(explainSql(sql, dialect, context))
  return finish(statement, draft, isSql ? undefined : sql)
}

/** The parts of the input, how the explainer read it, and the findings of the file. */
function readInput(
  input: string | readonly string[],
  { dialect, migrator }: ExplainMigrationOptions,
): Pick<MigrationExplanation, 'format' | 'findings'> & { pieces: Piece[] } {
  if (typeof input !== 'string') {
    const pieces = input.map((sql): Piece => ({ type: 'sql', statement: clean(sql), sql }))
    return { format: 'statements', findings: [], pieces }
  }
  const format = formatOf(input, migrator)
  return {
    format,
    findings: lintFindings(input, format),
    pieces: READERS[format](input, dialect),
  }
}

/**
 * Explains a migration: a list of SQL statements, or the text of a migration file. For a
 * Rails, Django, Kysely or Alembic file it reads the SQL in the file and the DSL calls that the
 * Benchdog compiler writes. Each other call is a record with the kind `unknown`. It reads the
 * up direction only.
 */
export function explainMigration(
  input: string | readonly string[],
  options: ExplainMigrationOptions,
): MigrationExplanation {
  const { dialect } = options
  const { format, findings, pieces } = readInput(input, options)
  const context = newContext()
  const statements = pieces.map(piece => pieceRecord(piece, dialect, context))
  return { dialect, format, statements, findings }
}
