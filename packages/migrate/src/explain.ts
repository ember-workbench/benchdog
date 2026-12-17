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
import type { LintMigrator } from './lint.js'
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

/** One piece of a scan: the text that it keeps, and where the scan goes on. */
interface Scan {
  out: string
  next: number
}

/** A scanner reads the text at one index. It gives null when its form is not there. */
type Scanner = (sql: string, i: number) => Scan | null

const lineComment: Scanner = (sql, i) => {
  if (!sql.startsWith('--', i)) return null
  const end = sql.indexOf('\n', i)
  return { out: '', next: end === -1 ? sql.length : end }
}

const blockComment: Scanner = (sql, i) => {
  if (!sql.startsWith('/*', i)) return null
  const end = sql.indexOf('*/', i + 2)
  return { out: ' ', next: end === -1 ? sql.length : end + 2 }
}

const dollarQuoted: Scanner = (sql, i) => {
  if (sql[i] !== '$') return null
  const dollar = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))
  if (!dollar) return null
  const end = sql.indexOf(dollar[0], i + dollar[0].length)
  return { out: ' $$ ', next: end === -1 ? sql.length : end + dollar[0].length }
}

const stringLiteral: Scanner = (sql, i) => {
  if (sql[i] !== "'") return null
  return { out: "'?'", next: stringEnd(sql, i + 1) + 1 }
}

/** The index of the quote that closes a string. A doubled quote does not close it. */
function stringEnd(sql: string, from: number): number {
  let j = from
  while (j < sql.length) {
    if (sql[j] !== "'") j++
    else if (sql[j + 1] === "'") j += 2
    else break
  }
  return j
}

const quotedName: Scanner = (sql, i) => {
  const char = sql[i]!
  if (char !== '"' && char !== '`') return null
  const end = sql.indexOf(char, i + 1)
  const stop = end === -1 ? sql.length : end + 1
  return { out: sql.slice(i, stop), next: stop }
}

const SKELETON_SCANNERS: Scanner[] = [
  lineComment,
  blockComment,
  dollarQuoted,
  stringLiteral,
  quotedName,
]

function skeletonStep(sql: string, i: number): Scan {
  for (const scanner of SKELETON_SCANNERS) {
    const found = scanner(sql, i)
    if (found) return found
  }
  return { out: sql[i]!, next: i + 1 }
}

/**
 * The statement with no comments, with each string as `'?'` and each dollar-quoted body as
 * `$$`, and with one space between words. The rules match this form.
 */
function skeleton(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const step = skeletonStep(sql, i)
    out += step.out
    i = step.next
  }
  return out
    .replace(/\s+/g, ' ')
    .replace(/[;\s]+$/, '')
    .trim()
}

/** The change of the depth of a list at one character. */
const depthChange = (char: string): number =>
  char === '(' || char === '[' ? 1 : char === ')' || char === ']' ? -1 : 0

/** The parts of a list at the commas that are not in parentheses. */
function splitTop(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!
    if (quote) {
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === '`' || char === "'") {
      quote = char
      continue
    }
    depth += depthChange(char)
    if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts.filter(part => part !== '')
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

/** The lock of a statement that locks a table other than its own. */
const lockOnTable = (locks: ExplainLocks, table: string): ExplainLocks => ({
  level: locks.level,
  blocksReads: locks.blocksReads,
  blocksWrites: locks.blocksWrites,
  table,
  why: locks.why,
  source: locks.source,
  rule: locks.rule,
})

const lockOf = (
  level: string,
  waits: { reads: boolean | Unknown; writes: boolean | Unknown },
  name: string,
  why: string,
): ExplainLocks => ({
  level,
  blocksReads: waits.reads,
  blocksWrites: waits.writes,
  why,
  source: 'rule',
  rule: name,
})

/** SQLite: a read takes a shared lock, and each other statement takes the one write lock. */
function sqliteLock(read: boolean): ExplainLocks {
  if (read) {
    return lockOf(
      'SHARED',
      { reads: false, writes: false },
      'sqlite_shared_read',
      'SQLite: a read takes a shared lock on the database file.',
    )
  }
  return lockOf(
    'DATABASE WRITE LOCK',
    { reads: 'unknown', writes: true },
    'sqlite_single_writer',
    'SQLite has one writer for the database file. Each other writer waits. In WAL mode a reader does not wait. In the other journal modes a reader waits for the commit.',
  )
}

/** MySQL (InnoDB): a read and a data change take no table lock. A schema change varies. */
function mysqlLock(read: boolean, data: boolean): ExplainLocks {
  const none = { reads: false, writes: false }
  if (read) {
    return lockOf(
      'none',
      none,
      'mysql_innodb_plain_read',
      'MySQL (InnoDB): a plain read takes no row lock.',
    )
  }
  if (data) {
    return lockOf(
      'ROW LOCKS',
      none,
      'mysql_innodb_row_locks',
      'MySQL (InnoDB): the statement locks the rows that it changes, not the table. A write to one of these rows waits.',
    )
  }
  return lockOf(
    'unknown',
    { reads: 'unknown', writes: 'unknown' },
    'mysql_online_ddl_varies',
    'MySQL takes an exclusive metadata lock for a part of each schema change. The time that reads and writes wait depends on the version, the storage engine and the ALGORITHM. The explainer does not know them.',
  )
}

/**
 * The lock of a statement. `level` is the lock that PostgreSQL takes. The other engines have
 * one rule each for a schema change, a data change and a read.
 */
function lock(dialect: Dialect, level: PgLevel, name: string, why: string): ExplainLocks {
  if (level === 'none') {
    return lockOf('none', { reads: false, writes: false }, name, why)
  }
  if (dialect === 'postgres') {
    const waits = PG_LOCKS[level]!
    return lockOf(level, waits, name, why)
  }
  const read = level === 'ACCESS SHARE' || level === 'ROW SHARE'
  if (dialect === 'sqlite') return sqliteLock(read)
  return mysqlLock(read, level === 'ROW EXCLUSIVE')
}

const UNKNOWN_LOCK = (why: string): ExplainLocks => ({
  level: 'unknown',
  blocksReads: 'unknown',
  blocksWrites: 'unknown',
  why,
  source: 'rule',
  rule: 'unknown_statement',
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
  rewrite: rule<Tri>('unknown', 'unknown_statement', why),
  reversible: rule<Tri>('unknown', 'unknown_statement', why),
  dataLoss: { risk: 'unknown', why, rule: 'unknown_statement' },
  nMinusOne: { compatible: 'unknown', why, rule: 'unknown_statement' },
  findings: [
    finding(
      'unknown_statement',
      'warning',
      'The explainer has no rule for this statement. A person must read it.',
    ),
  ],
})

/** The rewrite of a schema change that only changes the catalog. */
const noRewrite = (dialect: Dialect, name: string, why: string): ExplainFact<Tri> =>
  dialect === 'mysql'
    ? rule<Tri>(
        'unknown',
        'mysql_online_ddl_varies',
        'MySQL: the ALGORITHM (INSTANT, INPLACE or COPY) depends on the version and the table. COPY writes the table again.',
      )
    : rule<Tri>(false, name, why)

/** The findings of a schema change: the lock queue (strong lock) and the implicit commit. */
const ddlFindings = (dialect: Dialect, strong: boolean): ExplainFinding[] => [
  ...(dialect === 'postgres' && strong ? [LOCK_QUEUE] : []),
  ...(dialect === 'mysql' ? [IMPLICIT_COMMIT] : []),
]

const DEFAULT_LITERAL =
  /\bDEFAULT\s+(?:'\?'(?:\s*::\s*[\w ."()]+?)?|[-+]?\d+(?:\.\d+)?|TRUE|FALSE|NULL)(?=\s*(?:$|,|\)|NOT\b|NULL\b|CHECK\b|REFERENCES\b|UNIQUE\b|PRIMARY\b|CONSTRAINT\b|COLLATE\b))/i

/** What the definition of a new column says. The rules for ADD COLUMN read these flags. */
interface ColumnFlags {
  notNull: boolean
  hasDefault: boolean
  literal: boolean
  serial: boolean
  generated: boolean
}

function columnFlags(definition: string): ColumnFlags {
  const type = definition.replace(new RegExp(`^${ID}\\s*`), '')
  return {
    notNull: /\bNOT\s+NULL\b/i.test(definition),
    hasDefault: /\bDEFAULT\b/i.test(definition),
    literal: DEFAULT_LITERAL.test(definition),
    serial: /^(?:small|big)?serial\b/i.test(type),
    generated: /\bGENERATED\b/i.test(definition),
  }
}

/** True when the old code cannot insert a row: the column has no default and no generator. */
const breaksOldInserts = (flags: ColumnFlags): boolean =>
  flags.notNull && !flags.hasDefault && !flags.serial && !flags.generated

/** The rewrite of ADD COLUMN on PostgreSQL. */
function pgAddColumnRewrite(definition: string, flags: ColumnFlags): ExplainFact<Tri> {
  if (flags.serial || flags.generated) {
    const stored = flags.serial || /\b(?:STORED|IDENTITY)\b/i.test(definition)
    return rule<Tri>(
      stored ? true : 'unknown',
      'pg_add_column_computed_rewrites',
      'PostgreSQL: a serial, an identity or a stored generated column needs a value for each row. The table is written again.',
    )
  }
  if (flags.hasDefault && !flags.literal) {
    return rule<Tri>(
      'unknown',
      'pg_add_column_default_volatility',
      'PostgreSQL: a default that is volatile (for example random() or clock_timestamp()) writes the table again. The explainer does not know the volatility of this expression.',
    )
  }
  return rule<Tri>(
    false,
    flags.hasDefault ? 'pg_add_column_constant_default' : 'pg_add_column_no_default',
    flags.hasDefault
      ? 'PostgreSQL 11 and later: a constant default is in the catalog. The rows stay as they are.'
      : 'PostgreSQL: a column with no default is in the catalog only. The rows stay as they are.',
  )
}

function addColumnRewrite(
  dialect: Dialect,
  definition: string,
  flags: ColumnFlags,
): ExplainFact<Tri> {
  if (dialect === 'mysql') return noRewrite(dialect, '', '')
  if (dialect === 'sqlite') {
    return rule<Tri>(
      false,
      'sqlite_add_column_no_rewrite',
      'SQLite: ADD COLUMN changes the schema text only. It does not write the rows.',
    )
  }
  return pgAddColumnRewrite(definition, flags)
}

function addColumnFindings(
  dialect: Dialect,
  definition: string,
  flags: ColumnFlags,
): ExplainFinding[] {
  const findings: ExplainFinding[] = []
  if (breaksOldInserts(flags)) {
    findings.push(
      finding(
        'not_null_no_default',
        'error',
        'A NOT NULL column with no default fails on a table that has rows. Add the column as nullable, backfill it, then set NOT NULL.',
      ),
    )
  }
  if (/\bREFERENCES\b/i.test(definition)) {
    findings.push(
      finding(
        'inline_foreign_key',
        'warning',
        'The column has a foreign key. PostgreSQL also takes a SHARE ROW EXCLUSIVE lock on the other table. Add the constraint as NOT VALID in a second step.',
      ),
    )
  }
  if (/\b(?:UNIQUE|PRIMARY\s+KEY)\b/i.test(definition)) {
    findings.push(
      finding(
        'inline_unique',
        'warning',
        'The column has a unique constraint. The engine builds its index while it holds the lock of the statement.',
      ),
    )
  }
  return [...findings, ...ddlFindings(dialect, true)]
}

const ADD_COLUMN_LOCK = (dialect: Dialect): ExplainLocks =>
  lock(
    dialect,
    'ACCESS EXCLUSIVE',
    'pg_alter_table_access_exclusive',
    'PostgreSQL: ALTER TABLE ... ADD COLUMN takes an ACCESS EXCLUSIVE lock. The lock is short when there is no rewrite.',
  )

function addColumn(dialect: Dialect, table: string, definition: string): Draft {
  const flags = columnFlags(definition)
  return {
    kind: 'add_column',
    table,
    locks: ADD_COLUMN_LOCK(dialect),
    rewrite: addColumnRewrite(dialect, definition, flags),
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
    nMinusOne: breaksOldInserts(flags)
      ? {
          compatible: false,
          why: 'The old code does not write the column. Each INSERT of the old code fails.',
          rule: 'not_null_breaks_old_inserts',
        }
      : {
          compatible: true,
          why: 'The old code does not read or write the column. Its INSERT gets NULL or the default.',
          rule: 'additive_change',
        },
    findings: addColumnFindings(dialect, definition, flags),
  }
}

function dropColumn(dialect: Dialect, table: string): Draft {
  const rewrite =
    dialect === 'postgres'
      ? rule<Tri>(
          false,
          'pg_drop_column_no_rewrite',
          'PostgreSQL: DROP COLUMN marks the column as dropped in the catalog. The space stays until the table is written again.',
        )
      : dialect === 'sqlite'
        ? rule<Tri>(
            true,
            'sqlite_drop_column_rewrites',
            'SQLite 3.35 and later: DROP COLUMN writes each row again to remove the values.',
          )
        : noRewrite(dialect, '', '')
  return {
    kind: 'drop_column',
    table,
    locks: lock(
      dialect,
      'ACCESS EXCLUSIVE',
      'pg_alter_table_access_exclusive',
      'PostgreSQL: ALTER TABLE ... DROP COLUMN takes an ACCESS EXCLUSIVE lock. The lock is short.',
    ),
    rewrite,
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
    findings: [
      ...(dialect === 'postgres' ? [LOCK_QUEUE] : []),
      ...(dialect === 'mysql' ? [IMPLICIT_COMMIT] : []),
    ],
  }
}

/** A schema change that takes the strong lock for a short time and changes the catalog only. */
function catalogChange(
  dialect: Dialect,
  kind: StatementKind,
  table: string,
  parts: Pick<Draft, 'reversible' | 'dataLoss' | 'nMinusOne'> & { findings?: ExplainFinding[] },
): Draft {
  return {
    kind,
    table,
    locks: lock(
      dialect,
      'ACCESS EXCLUSIVE',
      'pg_alter_table_access_exclusive',
      'PostgreSQL: this form of ALTER TABLE takes an ACCESS EXCLUSIVE lock.',
    ),
    rewrite: noRewrite(dialect, 'catalog_only', 'The statement changes the catalog only.'),
    ...parts,
    findings: [
      ...(parts.findings ?? []),
      ...(dialect === 'postgres' ? [LOCK_QUEUE] : []),
      ...(dialect === 'mysql' ? [IMPLICIT_COMMIT] : []),
    ],
  }
}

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

type ConstraintType = 'check' | 'foreign_key' | 'unique' | 'primary_key' | 'other'

const CONSTRAINT_TYPES: [RegExp, ConstraintType][] = [
  [/^CHECK\b/i, 'check'],
  [/^FOREIGN\s+KEY\b/i, 'foreign_key'],
  [/^UNIQUE\b/i, 'unique'],
  [/^PRIMARY\s+KEY\b/i, 'primary_key'],
]

const constraintType = (body: string): ConstraintType =>
  CONSTRAINT_TYPES.find(([pattern]) => pattern.test(body))?.[1] ?? 'other'

const NOT_NULL_CHECK = new RegExp(`^CHECK\\s*\\(\\s*(${ID})\\s+IS\\s+NOT\\s+NULL\\s*\\)`, 'i')

/** Remembers a named CHECK (column IS NOT NULL), for a later SET NOT NULL. */
function rememberNotNullCheck(context: Context, table: string, name: string, body: string): void {
  const column = NOT_NULL_CHECK.exec(body)
  if (!column) return
  context.notNullChecks.set(`${table}.${bare(name)}`, {
    column: bare(column[1]!),
    valid: !/\bNOT\s+VALID\b/i.test(body),
  })
}

function constraintLocks(dialect: Dialect, type: ConstraintType): ExplainLocks {
  if (type === 'foreign_key') {
    return lock(
      dialect,
      'SHARE ROW EXCLUSIVE',
      'pg_add_foreign_key_share_row_exclusive',
      'PostgreSQL: ADD FOREIGN KEY takes a SHARE ROW EXCLUSIVE lock on the table and on the table that it refers to.',
    )
  }
  return lock(
    dialect,
    'ACCESS EXCLUSIVE',
    'pg_alter_table_access_exclusive',
    'PostgreSQL: ADD CONSTRAINT takes an ACCESS EXCLUSIVE lock.',
  )
}

/** The finding about the work of the engine on the rows that are there. */
function constraintScan(type: ConstraintType, body: string): ExplainFinding[] {
  if (type === 'check' || type === 'foreign_key') {
    return [
      /\bNOT\s+VALID\b/i.test(body)
        ? finding(
            'constraint_not_valid',
            'info',
            'NOT VALID: the engine does not read the rows that are there. It checks each new write. VALIDATE CONSTRAINT checks the old rows later.',
          )
        : finding(
            'constraint_scan_under_lock',
            'warning',
            'The engine reads each row of the table while it holds the lock. Add the constraint as NOT VALID, then run VALIDATE CONSTRAINT.',
          ),
    ]
  }
  if (/\bUSING\s+INDEX\b/i.test(body)) return []
  return [
    finding(
      'constraint_builds_index',
      'warning',
      'The engine builds a unique index while it holds the lock. On PostgreSQL, make the index with CREATE UNIQUE INDEX CONCURRENTLY first, then add the constraint with USING INDEX.',
    ),
  ]
}

function constraintFindings(
  dialect: Dialect,
  type: ConstraintType,
  body: string,
): ExplainFinding[] {
  return [
    ...(dialect === 'postgres' && type !== 'foreign_key' ? [LOCK_QUEUE] : []),
    ...(dialect === 'sqlite' ? [UNSUPPORTED_SQLITE] : []),
    ...(dialect === 'mysql' ? [IMPLICIT_COMMIT] : []),
    ...constraintScan(type, body),
  ]
}

function addConstraint(dialect: Dialect, table: string, text: string, context: Context): Draft {
  const named = new RegExp(`^ADD\\s+CONSTRAINT\\s+(${ID})\\s+(.*)$`, 'i').exec(text)
  const body = named ? named[2]! : text.replace(/^ADD\s+/i, '')
  const type = constraintType(body)
  if (type === 'other') {
    return { ...unknownDraft('The explainer has no rule for this constraint.'), table }
  }
  if (type === 'check' && named) rememberNotNullCheck(context, table, named[1]!, body)
  return {
    kind: 'add_constraint',
    table,
    locks: constraintLocks(dialect, type),
    rewrite: noRewrite(
      dialect,
      'constraint_no_rewrite',
      'A constraint does not write the rows again.',
    ),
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
    findings: constraintFindings(dialect, type, body),
  }
}

/** One action of ALTER TABLE, and what the rules of its form need. */
interface Action {
  dialect: Dialect
  table: string
  action: string
  context: Context
}

/** A rule gives the record of the forms that it knows, and null for the other forms. */
type ActionRule = (input: Action) => Draft | null

const unknownForm = (table: string, what = 'ALTER TABLE'): Draft => ({
  ...unknownDraft(`The explainer has no rule for this form of ${what}.`),
  table,
})

const matches = (pattern: RegExp, text: string): boolean => pattern.test(text)

const ADD_CONSTRAINT_FORM = /^ADD\s+(?:CONSTRAINT|CHECK|FOREIGN\s+KEY|UNIQUE|PRIMARY\s+KEY)\b/i
const ADD_UNKNOWN_FORM = /^ADD\s+(?:INDEX|KEY|FULLTEXT|SPATIAL|PARTITION)\b/i
const ADD_COLUMN_FORM = /^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(.+)$/i
const VALIDATE_FORM = new RegExp(`^VALIDATE\\s+CONSTRAINT\\s+(${ID})$`, 'i')
const DROP_CONSTRAINT_FORM = new RegExp(
  `^DROP\\s+CONSTRAINT\\s+(?:IF\\s+EXISTS\\s+)?${ID}(?:\\s+(?:CASCADE|RESTRICT))?$`,
  'i',
)
const DROP_UNKNOWN_FORM =
  /^DROP\s+(?:PRIMARY\s+KEY|FOREIGN\s+KEY|INDEX|KEY|PARTITION|DEFAULT|NOT\s+NULL|IDENTITY|EXPRESSION)\b/i
const DROP_COLUMN_FORM = new RegExp(
  `^DROP\\s+(?:COLUMN\\s+)?(?:IF\\s+EXISTS\\s+)?${ID}(?:\\s+(?:CASCADE|RESTRICT))?$`,
  'i',
)
const RENAME_UNKNOWN_FORM = /^RENAME\s+(?:CONSTRAINT|INDEX|KEY)\b/i
const RENAME_TABLE_FORM = new RegExp(`^RENAME\\s+(?:TO|AS)\\s+${NAME}$`, 'i')
const RENAME_COLUMN_FORM = new RegExp(`^RENAME\\s+(?:COLUMN\\s+)?${ID}\\s+TO\\s+${ID}$`, 'i')
const ALTER_COLUMN_FORM = new RegExp(`^ALTER\\s+(?:COLUMN\\s+)?(${ID})\\s+(.+)$`, 'i')
const MODIFY_FORM = /^(?:MODIFY|CHANGE)\b/i

const addConstraintAction: ActionRule = ({ dialect, table, action, context }) =>
  matches(ADD_CONSTRAINT_FORM, action) ? addConstraint(dialect, table, action, context) : null

const addUnknownAction: ActionRule = ({ table, action }) =>
  matches(ADD_UNKNOWN_FORM, action) ? unknownForm(table) : null

const addColumnAction: ActionRule = ({ dialect, table, action }) => {
  const m = ADD_COLUMN_FORM.exec(action)
  return m ? addColumn(dialect, table, m[1]!) : null
}

function validateConstraint(dialect: Dialect, table: string): Draft {
  return {
    kind: 'validate_constraint',
    table,
    locks: lock(
      dialect,
      'SHARE UPDATE EXCLUSIVE',
      'pg_validate_constraint_share_update_exclusive',
      'PostgreSQL: VALIDATE CONSTRAINT takes a SHARE UPDATE EXCLUSIVE lock. Reads and writes go on. For a foreign key it also takes a ROW SHARE lock on the other table.',
    ),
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
    findings: [
      finding(
        'validate_scans',
        'info',
        'The engine reads each row of the table. The statement fails when a row breaks the constraint.',
      ),
      ...(dialect === 'postgres'
        ? []
        : [finding('postgres_only', 'error', 'Only PostgreSQL has VALIDATE CONSTRAINT.')]),
    ],
  }
}

const validateAction: ActionRule = ({ dialect, table, action, context }) => {
  const m = VALIDATE_FORM.exec(action)
  if (!m) return null
  const check = context.notNullChecks.get(`${table}.${bare(m[1]!)}`)
  if (check) check.valid = true
  return validateConstraint(dialect, table)
}

const dropConstraintAction: ActionRule = ({ dialect, table, action }) => {
  if (!matches(DROP_CONSTRAINT_FORM, action)) return null
  return catalogChange(dialect, 'drop_constraint', table, {
    reversible: rule<Tri>(
      true,
      'object_with_no_data',
      'A constraint holds no data. Add it again from its definition. The engine then checks the rows again.',
    ),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: true,
      why: 'The old code wrote rows that pass the constraint. It works with no constraint.',
      rule: 'less_strict',
    },
    findings: dialect === 'sqlite' ? [UNSUPPORTED_SQLITE] : [],
  })
}

const dropUnknownAction: ActionRule = ({ table, action }) =>
  matches(DROP_UNKNOWN_FORM, action) ? unknownForm(table) : null

const dropColumnAction: ActionRule = ({ dialect, table, action }) =>
  matches(DROP_COLUMN_FORM, action) ? dropColumn(dialect, table) : null

const renameUnknownAction: ActionRule = ({ table, action }) =>
  matches(RENAME_UNKNOWN_FORM, action) ? unknownForm(table) : null

/** A rename of a table or of a column: a second rename puts the old name back. */
const renameChange = (
  dialect: Dialect,
  kind: 'rename_table' | 'rename_column',
  table: string,
  what: 'table' | 'column',
): Draft =>
  catalogChange(dialect, kind, table, {
    reversible: rule<Tri>(true, 'rename_reversible', 'A second rename puts the old name back.'),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: false,
      why: `Old code that uses the old name of the ${what} fails.`,
      rule: 'rename_breaks_old_code',
    },
  })

const renameTableAction: ActionRule = ({ dialect, table, action }) =>
  matches(RENAME_TABLE_FORM, action) ? renameChange(dialect, 'rename_table', table, 'table') : null

const renameColumnAction: ActionRule = ({ dialect, table, action }) =>
  matches(RENAME_COLUMN_FORM, action)
    ? renameChange(dialect, 'rename_column', table, 'column')
    : null

/** One change of ALTER COLUMN: the text after the name of the column. */
interface ColumnChange {
  dialect: Dialect
  table: string
  column: string
  context: Context
  unsupported: ExplainFinding[]
}

function alterColumnType({ dialect, table, unsupported }: ColumnChange): Draft {
  const why =
    'The result depends on the old type and the new type. The explainer reads the statement only: it does not know the old type.'
  return {
    kind: 'alter_column_type',
    table,
    locks: lock(
      dialect,
      'ACCESS EXCLUSIVE',
      'pg_alter_table_access_exclusive',
      'PostgreSQL: ALTER COLUMN ... TYPE takes an ACCESS EXCLUSIVE lock. It holds the lock for the time of the rewrite.',
    ),
    rewrite: rule<Tri>(
      'unknown',
      'pg_alter_type_rewrite_depends',
      'PostgreSQL: a change to a type with the same binary form (for example varchar(50) to varchar(100) or to text) does not write the table again. Each other change does. The explainer does not know the old type.',
    ),
    reversible: rule<Tri>('unknown', 'type_change_depends', why),
    dataLoss: {
      risk: 'unknown',
      why: `A change to a smaller type can lose a part of a value. ${why}`,
      rule: 'type_change_depends',
    },
    nMinusOne: { compatible: 'unknown', why, rule: 'type_change_depends' },
    findings: [
      finding(
        'type_change',
        'warning',
        'A type change can write the table and its indexes again under an ACCESS EXCLUSIVE lock. Use a Benchdog plan with a new column.',
      ),
      ...unsupported,
      ...(dialect === 'postgres' ? [LOCK_QUEUE] : []),
    ],
  }
}

function setNotNull({ dialect, table, column, context, unsupported }: ColumnChange): Draft {
  const proven = [...context.notNullChecks.entries()].some(
    ([key, check]) => key.startsWith(`${table}.`) && check.column === column && check.valid,
  )
  return catalogChange(dialect, 'set_not_null', table, {
    reversible: rule<Tri>(
      true,
      'set_not_null_reversible',
      'DROP NOT NULL removes the rule. No value changes.',
    ),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: 'unknown',
      why: 'Old code that writes NULL to the column fails. The explainer does not know what the old code writes.',
      rule: 'constraint_on_old_writes',
    },
    findings: [
      proven
        ? finding(
            'not_null_scan_skipped',
            'info',
            'PostgreSQL 12 and later: a valid CHECK (column IS NOT NULL) proves that no row has NULL. The engine does not read the table.',
          )
        : finding(
            'not_null_full_scan',
            'warning',
            'The engine reads each row of the table while it holds the ACCESS EXCLUSIVE lock. On PostgreSQL 12 and later, add CHECK (column IS NOT NULL) NOT VALID and validate it first.',
          ),
      ...unsupported,
    ],
  })
}

function dropNotNull({ dialect, table, unsupported }: ColumnChange): Draft {
  return catalogChange(dialect, 'drop_not_null', table, {
    reversible: rule<Tri>(
      'unknown',
      'not_null_back_depends',
      'SET NOT NULL puts the rule back only when no row has NULL. A write after this statement can add a NULL.',
    ),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: true,
      why: 'The old code wrote a value. It works with no rule.',
      rule: 'less_strict',
    },
    findings: unsupported,
  })
}

const DEFAULT_REVERSIBLE = (): ExplainFact<Tri> =>
  rule<Tri>(
    true,
    'default_is_catalog',
    'The default is in the catalog only. A second statement puts the old default back.',
  )

function setDefault({ dialect, table, unsupported }: ColumnChange): Draft {
  return catalogChange(dialect, 'set_default', table, {
    reversible: DEFAULT_REVERSIBLE(),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: true,
      why: 'The default is used only for a new row that has no value for the column.',
      rule: 'default_for_new_rows',
    },
    findings: unsupported,
  })
}

function dropDefault({ dialect, table, unsupported }: ColumnChange): Draft {
  return catalogChange(dialect, 'drop_default', table, {
    reversible: DEFAULT_REVERSIBLE(),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: 'unknown',
      why: 'Old code that does not write the column gets NULL. That fails when the column is NOT NULL. The explainer does not know what the old code writes.',
      rule: 'default_removed',
    },
    findings: unsupported,
  })
}

const COLUMN_CHANGES: [RegExp, (change: ColumnChange) => Draft][] = [
  [/^(?:SET\s+DATA\s+)?TYPE\b/i, alterColumnType],
  [/^SET\s+NOT\s+NULL$/i, setNotNull],
  [/^DROP\s+NOT\s+NULL$/i, dropNotNull],
  [/^SET\s+DEFAULT\b/i, setDefault],
  [/^DROP\s+DEFAULT$/i, dropDefault],
]

const alterColumnAction: ActionRule = ({ dialect, table, action, context }) => {
  const m = ALTER_COLUMN_FORM.exec(action)
  if (!m) return null
  const found = COLUMN_CHANGES.find(([pattern]) => pattern.test(m[2]!))
  if (!found) return unknownForm(table, 'ALTER COLUMN')
  return found[1]({
    dialect,
    table,
    column: bare(m[1]!),
    context,
    unsupported: dialect === 'sqlite' ? [UNSUPPORTED_SQLITE] : [],
  })
}

const modifyAction: ActionRule = ({ dialect, table, action }) => {
  if (!matches(MODIFY_FORM, action)) return null
  const why =
    'MODIFY and CHANGE write the full definition of the column. The explainer does not know the old definition, so it does not know what changes.'
  return {
    kind: 'modify_column',
    table,
    locks: dialect === 'mysql' ? lock(dialect, 'ACCESS EXCLUSIVE', '', '') : UNKNOWN_LOCK(why),
    rewrite: rule<Tri>('unknown', 'modify_depends', why),
    reversible: rule<Tri>('unknown', 'modify_depends', why),
    dataLoss: { risk: 'unknown', why, rule: 'modify_depends' },
    nMinusOne: { compatible: 'unknown', why, rule: 'modify_depends' },
    findings: [
      ...(dialect === 'mysql'
        ? [IMPLICIT_COMMIT]
        : [finding('mysql_only', 'error', 'Only MySQL has MODIFY and CHANGE.')]),
    ],
  }
}

/** The rules of ALTER TABLE, in the order of the first match. */
const ACTION_RULES: ActionRule[] = [
  addConstraintAction,
  addUnknownAction,
  addColumnAction,
  validateAction,
  dropConstraintAction,
  dropUnknownAction,
  dropColumnAction,
  renameUnknownAction,
  renameTableAction,
  renameColumnAction,
  alterColumnAction,
  modifyAction,
]

/** One action of ALTER TABLE: the text after the table name, to the next comma. */
function alterAction(dialect: Dialect, table: string, action: string, context: Context): Draft {
  const input = { dialect, table, action, context }
  for (const actionRule of ACTION_RULES) {
    const draft = actionRule(input)
    if (draft) return draft
  }
  return unknownForm(table)
}

const RISK_ORDER: Risk[] = ['none', 'low', 'unknown', 'high']

/** One record for an ALTER TABLE with more than one action: the worst value of each field. */
function mergeDrafts(table: string, drafts: Draft[]): Draft {
  if (drafts.length === 1) return drafts[0]!
  const pick = <T>(items: T[], order: (item: T) => number): T =>
    items.reduce((worst, item) => (order(item) > order(worst) ? item : worst))
  const lockOrder = (draft: Draft): number => {
    if (draft.locks.level === 'ACCESS EXCLUSIVE') return 100
    if (draft.locks.level === 'unknown') return 50
    return PG_ORDER.indexOf(draft.locks.level)
  }
  // True is the bad value of a rewrite. False is the bad value of the other two.
  const bad = (value: Tri, worst: boolean): number =>
    value === worst ? 2 : value === 'unknown' ? 1 : 0
  const kinds = new Set(drafts.map(draft => draft.kind))
  const findings = new Map<string, ExplainFinding>()
  for (const draft of drafts) for (const item of draft.findings ?? []) findings.set(item.code, item)
  return {
    kind: kinds.size === 1 ? drafts[0]!.kind : 'alter_table',
    table,
    locks: pick(drafts, lockOrder).locks,
    rewrite: pick(drafts, draft => bad(draft.rewrite.value, true)).rewrite,
    reversible: pick(drafts, draft => bad(draft.reversible.value, false)).reversible,
    dataLoss: pick(drafts, draft => RISK_ORDER.indexOf(draft.dataLoss.risk)).dataLoss,
    nMinusOne: pick(drafts, draft => bad(draft.nMinusOne.compatible, false)).nMinusOne,
    findings: [...findings.values()],
  }
}

const LEDGER_GUARD = (dialect: Dialect, table = 'benchdog_migrations'): Draft => ({
  kind: 'ledger_guard',
  table,
  locks: lockOnTable(
    lock(
      dialect,
      'ACCESS SHARE',
      'benchdog_ledger_guard',
      'The ledger guard reads one row of the ledger. It fails when the migration is not in the cleanup_merged phase.',
    ),
    'benchdog_migrations',
  ),
  rewrite: rule<Tri>(false, 'benchdog_ledger_guard', 'The guard changes no table of the app.'),
  reversible: rule<Tri>(true, 'benchdog_ledger_guard', 'The guard changes no table of the app.'),
  dataLoss: {
    risk: 'none',
    why: 'The guard changes no table of the app.',
    rule: 'benchdog_ledger_guard',
  },
  nMinusOne: {
    compatible: true,
    why: 'The guard changes no table of the app.',
    rule: 'benchdog_ledger_guard',
  },
  findings: [],
})

const LEDGER_UPDATE = (dialect: Dialect): Draft => ({
  kind: 'ledger_update',
  table: 'benchdog_migrations',
  locks: lock(
    dialect,
    'ROW EXCLUSIVE',
    'benchdog_ledger_update',
    'The call changes the row of the migration in the ledger.',
  ),
  rewrite: rule<Tri>(false, 'benchdog_ledger_update', 'The call changes one row of the ledger.'),
  reversible: rule<Tri>(
    false,
    'benchdog_ledger_update',
    'The phase machine has no edge back from the contracted phase.',
  ),
  dataLoss: {
    risk: 'none',
    why: 'The call changes no table of the app.',
    rule: 'benchdog_ledger_update',
  },
  nMinusOne: {
    compatible: true,
    why: 'The call changes no table of the app.',
    rule: 'benchdog_ledger_update',
  },
  findings: [],
})

const ALL_ROWS = (): ExplainFinding =>
  finding(
    'all_rows',
    'warning',
    'The statement has no WHERE. It locks each row of the table until the transaction ends. A write to the table waits for that time.',
  )

function dmlReversible(kind: DmlKind, upsert: boolean): ExplainFact<Tri> {
  if (kind === 'insert' && !upsert) {
    return rule<Tri>(
      'unknown',
      'insert_back_depends',
      'A DELETE of the new rows is the way back. The statement does not say how to find them.',
    )
  }
  return rule<Tri>(false, 'old_values_not_kept', 'The statement does not keep the old values.')
}

function dmlDataLoss(kind: DmlKind, upsert: boolean): Draft['dataLoss'] {
  if (kind === 'delete') {
    return { risk: 'high', why: 'The statement removes rows.', rule: 'delete_removes_rows' }
  }
  if (kind === 'insert' && !upsert) {
    return { risk: 'none', why: 'An INSERT changes no row that is there.', rule: 'add_only' }
  }
  return {
    risk: 'unknown',
    why: 'The statement writes new values over old values. The explainer does not know if another column still has the old values.',
    rule: 'overwrite_depends',
  }
}

type DmlKind = 'insert' | 'update' | 'delete'

function dml(dialect: Dialect, kind: DmlKind, table: string, s: string): Draft {
  const findings = [DATA_CHANGE]
  if (kind !== 'insert' && !/\bWHERE\b/i.test(s)) findings.push(ALL_ROWS())
  const upsert =
    kind === 'insert' && /\bON\s+(?:CONFLICT\b.*\bDO\s+UPDATE|DUPLICATE\s+KEY\s+UPDATE)\b/i.test(s)
  return {
    kind,
    table,
    locks: lock(
      dialect,
      'ROW EXCLUSIVE',
      'pg_dml_row_exclusive',
      'PostgreSQL: INSERT, UPDATE and DELETE take a ROW EXCLUSIVE lock on the table. Reads and writes go on. A write to a row that the statement changed waits.',
    ),
    rewrite: rule<Tri>(
      false,
      'dml_no_rewrite',
      'A data change writes rows. It does not write the table again as a schema change does.',
    ),
    reversible: dmlReversible(kind, upsert),
    dataLoss: dmlDataLoss(kind, upsert),
    nMinusOne: {
      compatible: 'unknown',
      why: 'It depends on the rows and on the code. The explainer reads the statement only.',
      rule: 'data_change_depends',
    },
    findings,
  }
}

/** What a rule of `explainSql` reads: the statement, its skeleton, the dialect and the context. */
interface SqlInput {
  sql: string
  s: string
  dialect: Dialect
  context: Context
}

/** A rule gives the record of the statements that it knows, and null for the others. */
type SqlRule = (input: SqlInput) => Draft | null

const GUARD_TABLE = /^bdm_guard_/
const TEMP_TABLE_WHY = 'The table is a temporary table that this migration made.'

/** True when the text of a DO block is the guard that Benchdog writes: it reads the ledger only. */
const isLedgerGuard = (sql: string): boolean =>
  /benchdog_migrations/.test(sql) &&
  /RAISE\s+EXCEPTION/i.test(sql) &&
  !/\b(?:UPDATE|INSERT|DELETE|ALTER|DROP|CREATE|TRUNCATE|EXECUTE)\b/i.test(
    sql.replace(/'(?:[^']|'')*'/g, "''"),
  )

const doRule: SqlRule = ({ sql, s, dialect }) => {
  if (!/^DO\b/i.test(s)) return null
  if (isLedgerGuard(sql)) return LEDGER_GUARD(dialect)
  const why = 'A DO block runs code. The explainer does not read the code of a block.'
  return {
    ...unknownDraft(why),
    kind: 'do_block',
    findings: [finding('opaque_code', 'warning', `${why} A person must read it.`)],
  }
}

const transactionRule: SqlRule = ({ s, dialect }) => {
  if (!/^(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(s))
    return null
  const why = 'The statement starts or ends a transaction. It changes no table.'
  return {
    kind: 'transaction',
    locks: lock(dialect, 'none', 'transaction_control', why),
    rewrite: rule<Tri>(false, 'transaction_control', why),
    reversible: rule<Tri>(true, 'transaction_control', why),
    dataLoss: { risk: 'none', why, rule: 'transaction_control' },
    nMinusOne: { compatible: true, why, rule: 'transaction_control' },
  }
}

const FUNCTION_NO_LOCK = (dialect: Dialect): ExplainLocks =>
  lock(
    dialect,
    'none',
    'function_no_table_lock',
    'A function is not a table. The statement locks no table.',
  )

const CREATE_FUNCTION = new RegExp(
  `^CREATE\\s+(OR\\s+REPLACE\\s+)?(?:FUNCTION|PROCEDURE)\\s+(${NAME})`,
  'i',
)
const DROP_FUNCTION = new RegExp(
  `^DROP\\s+(?:FUNCTION|PROCEDURE)\\s+(?:IF\\s+EXISTS\\s+)?${NAME}`,
  'i',
)

const createFunctionRule: SqlRule = ({ s, dialect }) => {
  const m = CREATE_FUNCTION.exec(s)
  if (!m) return null
  const replace = m[1] !== undefined
  return {
    kind: 'create_function',
    locks: FUNCTION_NO_LOCK(dialect),
    rewrite: rule<Tri>(false, 'function_no_table_lock', 'The statement changes no table.'),
    reversible: replace
      ? rule<Tri>(
          'unknown',
          'replace_drops_old_body',
          'OR REPLACE removes the old body when the function is there. The statement does not have the old body.',
        )
      : rule<Tri>(true, 'object_with_no_data', 'DROP FUNCTION removes it. It holds no data.'),
    dataLoss: NO_LOSS,
    nMinusOne: replace
      ? {
          compatible: 'unknown',
          why: 'OR REPLACE changes a function that old code or a trigger can call. The explainer does not know the callers.',
          rule: 'replace_changes_callers',
        }
      : {
          compatible: true,
          why: 'The old code does not call a new function.',
          rule: 'additive_change',
        },
    findings: [
      ...(dialect === 'sqlite'
        ? [finding('sqlite_unsupported_function', 'error', 'SQLite has no CREATE FUNCTION.')]
        : []),
    ],
  }
}

const dropFunctionRule: SqlRule = ({ s, dialect }) => {
  if (!DROP_FUNCTION.test(s)) return null
  return {
    kind: 'drop_function',
    locks: FUNCTION_NO_LOCK(dialect),
    rewrite: rule<Tri>(false, 'function_no_table_lock', 'The statement changes no table.'),
    reversible: rule<Tri>(
      true,
      'object_with_no_data',
      'A function holds no data. Make it again from its definition.',
    ),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: 'unknown',
      why: 'Old code or a trigger that calls the function fails. The explainer does not know the callers.',
      rule: 'removal_of_callable',
    },
  }
}

const TRIGGER_NO_REWRITE = (dialect: Dialect): ExplainFact<Tri> =>
  noRewrite(dialect, 'trigger_no_rewrite', 'A trigger does not write the rows that are there.')

const CREATE_TRIGGER = new RegExp(
  `^CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?(?:TEMP(?:ORARY)?\\s+)?TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${NAME}\\s+.*?\\bON\\s+(${NAME})`,
  'i',
)
const DROP_TRIGGER = new RegExp(
  `^DROP\\s+TRIGGER\\s+(?:IF\\s+EXISTS\\s+)?${NAME}(?:\\s+ON\\s+(${NAME}))?`,
  'i',
)

const createTriggerRule: SqlRule = ({ s, dialect }) => {
  const m = CREATE_TRIGGER.exec(s)
  if (!m) return null
  return {
    kind: 'create_trigger',
    table: bare(m[1]!),
    locks: lock(
      dialect,
      'SHARE ROW EXCLUSIVE',
      'pg_create_trigger_share_row_exclusive',
      'PostgreSQL: CREATE TRIGGER takes a SHARE ROW EXCLUSIVE lock on the table. Reads go on. A write waits for the short time of the statement.',
    ),
    rewrite: TRIGGER_NO_REWRITE(dialect),
    reversible: rule<Tri>(
      true,
      'object_with_no_data',
      'DROP TRIGGER removes it. It holds no data.',
    ),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: 'unknown',
      why: 'The trigger runs for each write of the old code. The result depends on the body of the trigger. The explainer does not read it.',
      rule: 'trigger_body_not_read',
    },
    findings: ddlFindings(dialect, false),
  }
}

const dropTriggerRule: SqlRule = ({ s, dialect }) => {
  const m = DROP_TRIGGER.exec(s)
  if (!m) return null
  return {
    kind: 'drop_trigger',
    ...(m[1] ? { table: bare(m[1]) } : {}),
    locks: lock(
      dialect,
      'ACCESS EXCLUSIVE',
      'pg_drop_trigger_access_exclusive',
      'PostgreSQL: DROP TRIGGER takes an ACCESS EXCLUSIVE lock on the table. The lock is short.',
    ),
    rewrite: TRIGGER_NO_REWRITE(dialect),
    reversible: rule<Tri>(
      true,
      'object_with_no_data',
      'A trigger holds no data. Make it again from its definition.',
    ),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: 'unknown',
      why: 'The writes of the old code do not get the work of the trigger after this statement. The explainer does not read the body of the trigger.',
      rule: 'trigger_body_not_read',
    },
    findings: ddlFindings(dialect, true),
  }
}

const CREATE_INDEX = new RegExp(
  `^CREATE\\s+(UNIQUE\\s+)?(?:FULLTEXT\\s+|SPATIAL\\s+)?INDEX\\s+(CONCURRENTLY\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:${NAME}\\s+)?ON\\s+(?:ONLY\\s+)?(${NAME})`,
  'i',
)
const DROP_INDEX = new RegExp(
  `^DROP\\s+INDEX\\s+(CONCURRENTLY\\s+)?(?:IF\\s+EXISTS\\s+)?${NAME}(?:\\s+ON\\s+(${NAME}))?`,
  'i',
)

function createIndexFindings(
  dialect: Dialect,
  unique: boolean,
  concurrently: boolean,
): ExplainFinding[] {
  const findings: ExplainFinding[] = []
  if (dialect === 'postgres') {
    findings.push(
      concurrently
        ? finding(
            'concurrent_index',
            'info',
            'CREATE INDEX CONCURRENTLY cannot run in a transaction. When it fails, it leaves an INVALID index: drop that index, then try again.',
          )
        : finding(
            'index_blocks_writes',
            'warning',
            'CREATE INDEX with no CONCURRENTLY stops each write to the table for the time of the build. Use CREATE INDEX CONCURRENTLY.',
          ),
    )
  }
  if (concurrently && dialect !== 'postgres') {
    findings.push(
      finding('postgres_only', 'error', 'Only PostgreSQL has CREATE INDEX CONCURRENTLY.'),
    )
  }
  if (unique) {
    findings.push(
      finding('unique_can_fail', 'info', 'The statement fails when two rows have the same value.'),
    )
  }
  if (dialect === 'mysql') findings.push(IMPLICIT_COMMIT)
  return findings
}

const createIndexLock = (dialect: Dialect, concurrently: boolean): ExplainLocks =>
  concurrently
    ? lock(
        dialect,
        'SHARE UPDATE EXCLUSIVE',
        'pg_create_index_concurrently',
        'PostgreSQL: CREATE INDEX CONCURRENTLY takes a SHARE UPDATE EXCLUSIVE lock. Reads and writes go on. The build takes more time.',
      )
    : lock(
        dialect,
        'SHARE',
        'pg_create_index_share',
        'PostgreSQL: CREATE INDEX takes a SHARE lock for the time of the build. Reads go on. Each write waits.',
      )

const createIndexRule: SqlRule = ({ s, dialect }) => {
  const m = CREATE_INDEX.exec(s)
  if (!m) return null
  const unique = m[1] !== undefined
  const concurrently = m[2] !== undefined
  return {
    kind: 'create_index',
    table: bare(m[3]!),
    locks: createIndexLock(dialect, concurrently),
    rewrite: noRewrite(
      dialect,
      'index_no_rewrite',
      'The engine reads the table to build the index. It does not write the table again.',
    ),
    reversible: rule<Tri>(true, 'object_with_no_data', 'DROP INDEX removes it. It holds no data.'),
    dataLoss: NO_LOSS,
    nMinusOne: unique
      ? {
          compatible: 'unknown',
          why: 'Old code that writes the same value two times fails. The explainer does not know what the old code writes.',
          rule: 'constraint_on_old_writes',
        }
      : {
          compatible: true,
          why: 'An index that is not unique does not change the result of a query.',
          rule: 'additive_change',
        },
    findings: createIndexFindings(dialect, unique, concurrently),
  }
}

const dropIndexLock = (dialect: Dialect, concurrently: boolean): ExplainLocks =>
  concurrently
    ? lock(
        dialect,
        'SHARE UPDATE EXCLUSIVE',
        'pg_drop_index_concurrently',
        'PostgreSQL: DROP INDEX CONCURRENTLY takes a SHARE UPDATE EXCLUSIVE lock on the table of the index. Reads and writes go on.',
      )
    : lock(
        dialect,
        'ACCESS EXCLUSIVE',
        'pg_drop_index_access_exclusive',
        'PostgreSQL: DROP INDEX takes an ACCESS EXCLUSIVE lock on the table of the index. The lock is short.',
      )

const dropIndexRule: SqlRule = ({ s, dialect }) => {
  const m = DROP_INDEX.exec(s)
  if (!m) return null
  const concurrently = m[1] !== undefined
  return {
    kind: 'drop_index',
    ...(m[2] ? { table: bare(m[2]) } : {}),
    locks: dropIndexLock(dialect, concurrently),
    rewrite: noRewrite(
      dialect,
      'index_no_rewrite',
      'The statement removes the index. It does not write the table.',
    ),
    reversible: rule<Tri>(
      true,
      'object_with_no_data',
      'An index holds no data. Make it again from its definition. The build takes time.',
    ),
    dataLoss: NO_LOSS,
    nMinusOne: {
      compatible: true,
      why: 'The result of each query stays the same. A query that used the index can be slow.',
      rule: 'index_is_performance',
    },
    findings: [
      finding(
        'index_removed',
        'info',
        'A query that used the index can be slow after this statement.',
      ),
      ...ddlFindings(dialect, !concurrently),
    ],
  }
}

const CREATE_TABLE = new RegExp(
  `^CREATE\\s+(?:(GLOBAL\\s+|LOCAL\\s+)?(TEMP(?:ORARY)?)\\s+|UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${NAME})\\s*(.*)$`,
  'i',
)
const REFERENCES = new RegExp(`\\bREFERENCES\\s+(${NAME})`, 'gi')

/** True for a CREATE TABLE that copies rows or a definition from somewhere else. */
const copiesRows = (rest: string): boolean =>
  /^AS\b/i.test(rest) ||
  /\)\s*AS\s+(?:SELECT|WITH|TABLE|VALUES)\b/i.test(rest) ||
  /^(?:LIKE|PARTITION\s+OF)\b/i.test(rest)

function createTableLock(dialect: Dialect, temporary: boolean, references: string[]): ExplainLocks {
  if (references.length > 0) {
    return lockOnTable(
      lock(
        dialect,
        'SHARE ROW EXCLUSIVE',
        'pg_add_foreign_key_share_row_exclusive',
        'PostgreSQL: a foreign key takes a SHARE ROW EXCLUSIVE lock on the table that it refers to. A write to that table waits for the short time of the statement.',
      ),
      references.join(', '),
    )
  }
  if (dialect === 'sqlite' && !temporary) return lock(dialect, 'ACCESS EXCLUSIVE', '', '')
  return lock(
    dialect,
    'none',
    'new_table_no_lock',
    'The table is new. No query uses it, and the statement locks no other table.',
  )
}

const createTableRule: SqlRule = ({ s, dialect, context }) => {
  const m = CREATE_TABLE.exec(s)
  if (!m) return null
  const table = bare(m[3]!)
  const temporary = m[2] !== undefined
  const rest = m[4]!
  if (copiesRows(rest)) {
    return {
      ...unknownDraft(
        'The explainer has no rule for a CREATE TABLE that copies rows or a definition.',
      ),
      table,
    }
  }
  if (temporary) context.temp.add(table)
  if (temporary && GUARD_TABLE.test(table)) return LEDGER_GUARD(dialect, table)
  const references = [...rest.matchAll(REFERENCES)].map(match => bare(match[1]!))
  return {
    kind: 'create_table',
    table,
    locks: createTableLock(dialect, temporary, references),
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
    findings: dialect === 'mysql' && !temporary ? [IMPLICIT_COMMIT] : [],
  }
}

const DROP_TABLE = new RegExp(
  `^DROP\\s+(?:TEMPORARY\\s+)?TABLE\\s+(?:IF\\s+EXISTS\\s+)?(${NAME})`,
  'i',
)

/** The record of a DROP TABLE of a temporary table that the migration made. */
function dropTemporaryTable(dialect: Dialect, table: string): Draft {
  return {
    kind: 'drop_table',
    table,
    locks: lock(dialect, 'none', 'temporary_table', TEMP_TABLE_WHY),
    rewrite: rule<Tri>(false, 'temporary_table', TEMP_TABLE_WHY),
    reversible: rule<Tri>(true, 'temporary_table', TEMP_TABLE_WHY),
    dataLoss: { risk: 'none', why: TEMP_TABLE_WHY, rule: 'temporary_table' },
    nMinusOne: { compatible: true, why: TEMP_TABLE_WHY, rule: 'temporary_table' },
  }
}

function dropAppTable(dialect: Dialect, table: string): Draft {
  return {
    kind: 'drop_table',
    table,
    locks: lock(
      dialect,
      'ACCESS EXCLUSIVE',
      'pg_drop_table_access_exclusive',
      'PostgreSQL: DROP TABLE takes an ACCESS EXCLUSIVE lock on the table.',
    ),
    rewrite: rule<Tri>(
      false,
      'drop_table_no_rewrite',
      'The statement removes the table. It does not write rows.',
    ),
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
    nMinusOne: {
      compatible: false,
      why: 'Old code that reads or writes the table fails.',
      rule: 'removal_breaks_old_code',
    },
    findings: ddlFindings(dialect, true),
  }
}

const dropTableRule: SqlRule = ({ s, dialect, context }) => {
  const m = DROP_TABLE.exec(s)
  if (!m) return null
  const table = bare(m[1]!)
  if (context.temp.has(table) || GUARD_TABLE.test(table)) {
    context.temp.delete(table)
    if (GUARD_TABLE.test(table)) return LEDGER_GUARD(dialect, table)
    return dropTemporaryTable(dialect, table)
  }
  return dropAppTable(dialect, table)
}

const TRUNCATE = new RegExp(`^TRUNCATE\\s+(?:TABLE\\s+)?(?:ONLY\\s+)?(${NAME})`, 'i')

const truncateRule: SqlRule = ({ s, dialect }) => {
  const m = TRUNCATE.exec(s)
  if (!m) return null
  return {
    kind: 'truncate',
    table: bare(m[1]!),
    locks: lock(
      dialect,
      'ACCESS EXCLUSIVE',
      'pg_truncate_access_exclusive',
      'PostgreSQL: TRUNCATE takes an ACCESS EXCLUSIVE lock on the table.',
    ),
    rewrite: rule<Tri>(
      false,
      'truncate_no_copy',
      'The statement removes the rows. It does not copy them.',
    ),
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
    nMinusOne: {
      compatible: 'unknown',
      why: 'The old code runs, but each row that it reads is gone. The explainer does not know if the old code needs the rows.',
      rule: 'data_change_depends',
    },
    findings: [DATA_CHANGE, ...ddlFindings(dialect, true)],
  }
}

const ALTER_TABLE = new RegExp(
  `^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(${NAME})\\s*\\*?\\s+(.+)$`,
  'i',
)

const alterTableRule: SqlRule = ({ s, dialect, context }) => {
  const m = ALTER_TABLE.exec(s)
  if (!m) return null
  const table = bare(m[1]!)
  const drafts = splitTop(m[2]!).map(action => alterAction(dialect, table, action, context))
  return mergeDrafts(table, drafts)
}

const INSERT_INTO = new RegExp(
  `^INSERT\\s+(?:IGNORE\\s+)?(?:OR\\s+\\w+\\s+)?INTO\\s+(${NAME})`,
  'i',
)
const REPLACE_INTO = new RegExp(`^REPLACE\\s+INTO\\s+(${NAME})`, 'i')
const UPDATE_SET = new RegExp(`^UPDATE\\s+(?:ONLY\\s+)?(${NAME})\\s.*\\bSET\\b`, 'i')
const DELETE_FROM = new RegExp(`^DELETE\\s+FROM\\s+(?:ONLY\\s+)?(${NAME})`, 'i')

const insertRule: SqlRule = ({ s, dialect, context }) => {
  const m = INSERT_INTO.exec(s) ?? REPLACE_INTO.exec(s)
  if (!m) return null
  const table = bare(m[1]!)
  if (context.temp.has(table) || GUARD_TABLE.test(table)) {
    if (GUARD_TABLE.test(table)) return LEDGER_GUARD(dialect, table)
    return {
      ...dml(dialect, 'insert', table, s),
      locks: lock(dialect, 'none', 'temporary_table', TEMP_TABLE_WHY),
      nMinusOne: { compatible: true, why: TEMP_TABLE_WHY, rule: 'temporary_table' },
      findings: [],
    }
  }
  return dml(dialect, 'insert', table, s)
}

const updateRule: SqlRule = ({ s, dialect }) => {
  const m = UPDATE_SET.exec(s)
  return m ? dml(dialect, 'update', bare(m[1]!), s) : null
}

const deleteRule: SqlRule = ({ s, dialect }) => {
  const m = DELETE_FROM.exec(s)
  return m ? dml(dialect, 'delete', bare(m[1]!), s) : null
}

const selectRule: SqlRule = ({ s, dialect }) => {
  if (!/^SELECT\b/i.test(s) || /\bINTO\b/i.test(s)) return null
  const forUpdate = /\bFOR\s+(?:NO\s+KEY\s+)?(?:UPDATE|SHARE|KEY\s+SHARE)\b/i.test(s)
  const why = 'A SELECT changes no table.'
  return {
    kind: 'select',
    locks: forUpdate
      ? lock(
          dialect,
          'ROW SHARE',
          'pg_select_for_update_row_share',
          'PostgreSQL: SELECT ... FOR UPDATE takes a ROW SHARE lock on the table, and it locks the rows that it gives. A write to one of these rows waits.',
        )
      : lock(
          dialect,
          'ACCESS SHARE',
          'pg_select_access_share',
          'PostgreSQL: a SELECT takes an ACCESS SHARE lock. Only an ACCESS EXCLUSIVE lock waits for it.',
        ),
    rewrite: rule<Tri>(false, 'read_only', why),
    reversible: rule<Tri>(true, 'read_only', why),
    dataLoss: { risk: 'none', why, rule: 'read_only' },
    nMinusOne: { compatible: true, why, rule: 'read_only' },
  }
}

/** The rules of `explainSql`, in the order of the first match. */
const SQL_RULES: SqlRule[] = [
  doRule,
  transactionRule,
  createFunctionRule,
  dropFunctionRule,
  createTriggerRule,
  dropTriggerRule,
  createIndexRule,
  dropIndexRule,
  createTableRule,
  dropTableRule,
  truncateRule,
  alterTableRule,
  insertRule,
  updateRule,
  deleteRule,
  selectRule,
]

/** The record of one statement, with what the statements before it made. */
function explainSql(sql: string, dialect: Dialect, context: Context): Draft {
  const input = { sql, s: skeleton(sql), dialect, context }
  if (input.s === '') return unknownDraft('The statement is empty.')
  for (const sqlRule of SQL_RULES) {
    const draft = sqlRule(input)
    if (draft) return draft
  }
  return unknownDraft('The explainer has no rule for this statement.')
}

const finish = (statement: string, draft: Draft, sql?: string): Explanation => ({
  statement,
  ...(sql === undefined ? {} : { sql }),
  kind: draft.kind,
  ...(draft.table === undefined ? {} : { table: draft.table }),
  locks: draft.locks,
  rewrite: draft.rewrite,
  reversible: draft.reversible,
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

/** The index after the comment, the string or the dollar-quoted body at `i`. Null if none. */
function skipQuoted(text: string, i: number): number | null {
  if (text.startsWith('--', i)) return skipPast(text, i, '\n')
  if (text.startsWith('/*', i)) return skipPast(text, i + 2, '*/')
  const char = text[i]!
  if (char === "'" || char === '"' || char === '`') return skipPast(text, i + 1, char)
  const tag = char === '$' ? /^\$[A-Za-z_]*\$/.exec(text.slice(i)) : null
  return tag ? skipPast(text, i + tag[0].length, tag[0]) : null
}

/** The index after the next `close` from `from`, or the end of the text. */
function skipPast(text: string, from: number, close: string): number {
  const end = text.indexOf(close, from)
  return end === -1 ? text.length : end + close.length
}

/** True when the `;` at `end` closes the statement that starts at `start`. */
function endsStatement(text: string, start: number, end: number): boolean {
  const so = skeleton(text.slice(start, end))
  // The body of a trigger of SQLite or MySQL has a `;` after each statement. It ends at END.
  const compound = /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b.*\bBEGIN\b/i.test(so)
  return !compound || /\bEND$/i.test(so)
}

/** The statements of a SQL file. A `;` in a string, a dollar-quoted body or a trigger body stays. */
export function splitSql(text: string): string[] {
  if (text.includes(STATEMENT_BREAK)) {
    return text
      .split(STATEMENT_BREAK)
      .map(clean)
      .filter(part => skeleton(part) !== '')
  }
  const out: string[] = []
  let start = 0
  let i = 0
  const push = (end: number): void => {
    const part = clean(text.slice(start, end))
    if (skeleton(part) !== '') out.push(part)
    start = end + 1
  }
  while (i < text.length) {
    const skipped = skipQuoted(text, i)
    if (skipped !== null) {
      i = skipped
      continue
    }
    if (text[i] === ';' && endsStatement(text, start, i)) push(i)
    i++
  }
  push(text.length)
  return out
}

/** The index after the string at `i`, for a triple quote or a quote. Null when there is none. */
function skipString(text: string, i: number): number | null {
  const triple = text.slice(i, i + 3)
  if (triple === '"""' || triple === "'''") {
    const end = text.indexOf(triple, i + 3)
    return end === -1 ? text.length : end + 3
  }
  const char = text[i]!
  if (char !== '"' && char !== "'" && char !== '`') return null
  let j = i + 1
  while (j < text.length && text[j] !== char) j += text[j] === '\\' ? 2 : 1
  return j + 1
}

/** The index of the `)` that closes the `(` at `open`. It skips the strings. */
function closeParen(text: string, open: number): number {
  let depth = 0
  let i = open
  while (i < text.length) {
    const skipped = skipString(text, i)
    if (skipped !== null) {
      i = skipped
      continue
    }
    const char = text[i]!
    if (char === '(' || char === '[' || char === '{') depth++
    else if (char === ')' || char === ']' || char === '}') {
      depth--
      if (depth === 0) return i
    }
    i++
  }
  return -1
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
  const found = expression.match(STRING_LITERAL) ?? []
  const rest = expression.replace(STRING_LITERAL, '').replace(/[\s,[\]()]/g, '')
  if (found.length === 0 || rest !== '') return null
  if (/^[fFrRbB]+["']/.test(expression.trim())) return null
  return found.map(decode)
}

/** One part of a migration file: SQL, or a call that the explainer cannot read. */
type Piece =
  | { type: 'sql'; statement: string; sql: string; adjust?: (draft: Draft) => Draft }
  | { type: 'draft'; statement: string; draft: (dialect: Dialect) => Draft }
  | { type: 'unknown'; statement: string; why: string }

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

const sqlPieces = (text: string, statement?: string): Piece[] =>
  splitSql(text).map(sql => ({ type: 'sql', statement: statement ?? sql, sql }))

/** A string argument of code: SQL when it is a literal, and unknown for the rest. */
function codeSql(call: string, expression: string): Piece[] {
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
  return strings.flatMap(text => sqlPieces(text))
}

const q = (name: string): string => `"${name.replaceAll('"', '""')}"`

const rubyName = (arg: string | undefined): string | null => {
  const m = /^(?::(\w+)|"(\w+)"|'(\w+)')$/.exec(arg?.trim() ?? '')
  return m ? (m[1] ?? m[2] ?? m[3])! : null
}

const rubyOption = (args: string[], name: string): string | undefined => {
  for (const arg of args) {
    const m = new RegExp(`^${name}:\\s*(.+)$`).exec(arg.trim())
    if (m) return m[1]!.trim()
  }
  return undefined
}

const LITERAL_VALUE = /^(?:-?\d+(?:\.\d+)?|true|false|True|False|"[^"#]*"|'[^']*')$/

/** A default of Ruby or Python as SQL: a literal stays a literal, the rest is an expression. */
const sqlDefault = (value: string): string => {
  if (!LITERAL_VALUE.test(value)) return 'DEFAULT (expression())'
  if (/^["']/.test(value)) return `DEFAULT '${value.slice(1, -1).replaceAll("'", "''")}'`
  return `DEFAULT ${value.toLowerCase()}`
}

const RAILS_IGNORE =
  /^(?:#.*|end|reversible do \|\w+\||\w+\.up do|benchdog_safety_assured do|safety_assured do|safety_assured \{|\}|disable_ddl_transaction!|private|)$/

const indentOf = (line: string): number => line.length - line.trimStart().length

/** The index of the `end` that has the indent of the first line of a block. */
function skipBlock(lines: string[], from: number): number {
  const indent = indentOf(lines[from]!)
  let j = from + 1
  while (j < lines.length && !(lines[j]!.trim() === 'end' && indentOf(lines[j]!) === indent)) j++
  return j
}

type RailsBuilder = (table: string, column: string | null, args: string[]) => string | null

const railsAddColumn: RailsBuilder = (table, column, args) => {
  const type = rubyName(args[2])
  if (!column || !type) return null
  const nullable = rubyOption(args, 'null')
  const value = rubyOption(args, 'default')
  return [
    `ALTER TABLE ${q(table)} ADD COLUMN ${q(column)} ${type}`,
    ...(nullable === 'false' ? ['NOT NULL'] : []),
    ...(value === undefined || value === 'nil' ? [] : [sqlDefault(value)]),
  ].join(' ')
}

const railsChangeColumnNull: RailsBuilder = (table, column, args) => {
  if (!column || !/^(?:true|false)$/.test(args[2] ?? '')) return null
  const change = args[2] === 'false' ? 'SET' : 'DROP'
  return `ALTER TABLE ${q(table)} ALTER COLUMN ${q(column)} ${change} NOT NULL`
}

const railsAddCheck: RailsBuilder = (table, _column, args) => {
  if (!/^"[^"#]*"$/.test(args[1] ?? '')) return null
  const name = rubyOption(args, 'name')
  const constraint = name && /^"\w+"$/.test(name) ? `CONSTRAINT ${q(name.slice(1, -1))} ` : ''
  const validate = rubyOption(args, 'validate')
  return `ALTER TABLE ${q(table)} ADD ${constraint}CHECK (${args[1]!.slice(1, -1)})${validate === 'false' ? ' NOT VALID' : ''}`
}

/** A builder of the SQL of a check constraint that has a name: VALIDATE or DROP. */
const railsNamedCheck =
  (verb: 'VALIDATE' | 'DROP'): RailsBuilder =>
  (table, _column, args) => {
    const name = rubyOption(args, 'name')
    if (!name || !/^"\w+"$/.test(name)) return null
    return `ALTER TABLE ${q(table)} ${verb} CONSTRAINT ${q(name.slice(1, -1))}`
  }

/** The SQL of the calls of the Rails migration DSL that the explainer reads. */
const RAILS_CALLS = new Map<string, RailsBuilder>([
  ['add_column', railsAddColumn],
  [
    'remove_column',
    (table, column) => (column ? `ALTER TABLE ${q(table)} DROP COLUMN ${q(column)}` : null),
  ],
  ['create_table', table => `CREATE TABLE ${q(table)} ()`],
  ['drop_table', table => `DROP TABLE ${q(table)}`],
  ['change_column_null', railsChangeColumnNull],
  ['add_check_constraint', railsAddCheck],
  ['validate_check_constraint', railsNamedCheck('VALIDATE')],
  ['remove_check_constraint', railsNamedCheck('DROP')],
])

/** The SQL of one call of the Rails migration DSL, or null when the explainer has no rule. */
function railsCallSql(method: string | undefined, args: string[]): string | null {
  const table = rubyName(args[0])
  const build = method === undefined ? undefined : RAILS_CALLS.get(method)
  if (!table || !build) return null
  return build(table, rubyName(args[1]), args)
}

/** A heredoc of `execute`: the piece, and the index after the heredoc. */
function railsHeredoc(lines: string[], i: number, tag: string): { pieces: Piece[]; next: number } {
  let j = i + 1
  const body: string[] = []
  while (j < lines.length && lines[j]!.trim() !== tag) body.push(lines[j++]!)
  return { pieces: sqlPieces(body.join('\n')), next: j + 1 }
}

/** One call of the DSL: the piece, and the index after the block of the call. */
function railsCall(lines: string[], i: number, trimmed: string): { piece: Piece; next: number } {
  const call = /^(\w+)[\s(]+(.*?)\)?(\s+do\s*\|\w+\|)?$/.exec(trimmed)
  const sql = railsCallSql(call?.[1], call ? splitTop(call[2]!) : [])
  // The block of create_table has the columns. The explainer needs only the table.
  const end = call?.[3] ? skipBlock(lines, i) : i
  const statement = oneLine(lines.slice(i, end + 1).join('\n'))
  const piece: Piece = sql
    ? { type: 'sql', statement, sql }
    : {
        type: 'unknown',
        statement,
        why: 'The explainer has no rule for this call of the Rails migration DSL.',
      }
  return { piece, next: end + 1 }
}

/** The pieces of one line of the body of a Rails migration, and the index after them. */
function railsLine(lines: string[], i: number, trimmed: string): { pieces: Piece[]; next: number } {
  if (/^\w+\.down do\b/.test(trimmed)) return { pieces: [], next: skipBlock(lines, i) + 1 }
  const heredoc = /^execute\(?\s*<<[~-]?['"]?(\w+)['"]?\)?$/.exec(trimmed)
  if (heredoc) return railsHeredoc(lines, i, heredoc[1]!)
  const execute = /^execute[\s(]+(.+?)\)?$/.exec(trimmed)
  if (execute) {
    const value = execute[1]!
    // A Ruby string in double quotes can have an interpolation.
    return {
      pieces: value.includes('#{') ? codeSql(trimmed, 'interpolation') : codeSql(trimmed, value),
      next: i + 1,
    }
  }
  if (/^Benchdog::Migrate\.guard!\(/.test(trimmed)) {
    const draft = (dialect: Dialect): Draft => LEDGER_GUARD(dialect)
    return { pieces: [{ type: 'draft', statement: trimmed, draft }], next: i + 1 }
  }
  if (/^Benchdog::Migrate\.contracted!\(/.test(trimmed)) {
    return {
      pieces: [{ type: 'draft', statement: trimmed, draft: LEDGER_UPDATE }],
      next: i + 1,
    }
  }
  const { piece, next } = railsCall(lines, i, trimmed)
  return { pieces: [piece], next }
}

/** The parts of a Rails migration: the `up` or the `change` method. */
function railsPieces(text: string): Piece[] {
  const pieces: Piece[] = []
  const lines = text.split('\n')
  let inBody = false
  let i = 0
  while (i < lines.length) {
    const trimmed = lines[i]!.trim()
    if (/^def\s+(?:up|change)\b/.test(trimmed)) {
      inBody = true
      i++
    } else if (/^def\s+\w+/.test(trimmed) || trimmed === 'private') {
      inBody = false
      i++
    } else if (!inBody || RAILS_IGNORE.test(trimmed)) {
      i++
    } else {
      const line = railsLine(lines, i, trimmed)
      pieces.push(...line.pieces)
      i = line.next
    }
  }
  return pieces
}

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

const withFinding =
  (item: ExplainFinding) =>
  (draft: Draft): Draft => ({ ...draft, findings: [...(draft.findings ?? []), item] })

/** The pieces of a RunSQL call: its SQL argument, or an unknown piece. */
function djangoRunSql(call: string, statement: string, args: string[]): Piece[] {
  const first = args[0]
  const sql = pyArg(args, 'sql') ?? (first && !/^\w+\s*=/.test(first) ? first : undefined)
  if (sql) return codeSql(call, sql)
  return [{ type: 'unknown', statement, why: 'The call has no SQL argument.' }]
}

/** The piece of a RunPython call: the guard and the ledger update of Benchdog, or unknown. */
function djangoRunPython(text: string, statement: string, args: string[]): Piece {
  const fn = args[0]?.trim()
  if (fn === 'check_ledger' && /\bguard\(/.test(text)) {
    return { type: 'draft', statement, draft: dialect => LEDGER_GUARD(dialect) }
  }
  if (fn === 'mark_contracted' && /\bcontracted\(/.test(text)) {
    return { type: 'draft', statement, draft: LEDGER_UPDATE }
  }
  return {
    type: 'unknown',
    statement,
    why: 'RunPython runs code. The explainer does not read the code.',
  }
}

const DJANGO_DEFAULT_WHY =
  'Django uses `default` to fill the rows, then it removes the default from the database. The old code does not write the column, so each INSERT of the old code fails. Use `db_default` (Django 5.0) or a nullable column.'

/** The options of a field: `models.CharField(max_length=3)` gives `max_length=3`. */
function fieldOptions(definition: string): string[] {
  const open = definition.indexOf('(')
  if (open === -1) return []
  return splitTop(definition.slice(open + 1, closeParen(definition, open)))
}

/** The piece of an AddField call. The explainer reads the type, `null` and the defaults. */
function djangoAddField(statement: string, model: string, field: string, args: string[]): Piece {
  const definition = pyArg(args, 'field') ?? ''
  const type = /^models\.(\w+)/.exec(definition)?.[1]
  if (!type) {
    return {
      type: 'unknown',
      statement,
      why: 'The explainer cannot read the field of this AddField.',
    }
  }
  const options = fieldOptions(definition)
  const nullable = pyArg(options, 'null') === 'True'
  const value = pyArg(options, 'default')
  const dbDefault = pyArg(options, 'db_default')
  const defaults = dbDefault ?? value
  const sql = [
    `ALTER TABLE ${q(model)} ADD COLUMN ${q(field)} ${type}`,
    ...(nullable ? [] : ['NOT NULL']),
    ...(defaults === undefined ? [] : [sqlDefault(defaults)]),
  ].join(' ')
  const appDefault = !nullable && value !== undefined && dbDefault === undefined
  return {
    type: 'sql',
    statement,
    sql,
    adjust: draft => ({
      ...draft,
      ...(appDefault
        ? {
            nMinusOne: {
              compatible: false,
              why: DJANGO_DEFAULT_WHY,
              rule: 'django_default_not_in_database',
            },
          }
        : {}),
      findings: [...(draft.findings ?? []), DJANGO_MODEL_NAME],
    }),
  }
}

/** The piece of a call that changes a model or a field, or null for the other calls. */
function djangoModelPiece(name: string, statement: string, args: string[]): Piece | null {
  const model = pyString(pyArg(args, 'model_name'))
  const field = pyString(pyArg(args, 'name'))
  if (name === 'AddField' && model && field) return djangoAddField(statement, model, field, args)
  if (name === 'RemoveField' && model && field) {
    return djangoSqlPiece(statement, `ALTER TABLE ${q(model)} DROP COLUMN ${q(field)}`)
  }
  if (!field) return null
  if (name === 'CreateModel') {
    return djangoSqlPiece(
      `migrations.CreateModel(name="${field}", ...)`,
      `CREATE TABLE ${q(field.toLowerCase())} ()`,
    )
  }
  if (name === 'DeleteModel') {
    return djangoSqlPiece(statement, `DROP TABLE ${q(field.toLowerCase())}`)
  }
  return null
}

const djangoSqlPiece = (statement: string, sql: string): Piece => ({
  type: 'sql',
  statement,
  sql,
  adjust: withFinding(DJANGO_MODEL_NAME),
})

/** The pieces of one operation of a Django migration. */
function djangoCall(text: string, name: string, call: string, args: string[]): Piece[] {
  const statement = oneLine(call)
  if (name === 'SeparateDatabaseAndState') {
    // Only the database operations change the database.
    const database = pyArg(args, 'database_operations')
    return database ? djangoPieces(database) : []
  }
  if (name === 'RunSQL') return djangoRunSql(call, statement, args)
  if (name === 'RunPython') return [djangoRunPython(text, statement, args)]
  const piece = djangoModelPiece(name, statement, args)
  if (piece) return [piece]
  return [
    {
      type: 'unknown',
      statement,
      why: `The explainer has no rule for migrations.${name}. The SQL depends on the state of the models.`,
    },
  ]
}

/** The parts of the operations of a Django migration, in the order of the file. */
function djangoPieces(text: string): Piece[] {
  const pieces: Piece[] = []
  const pattern = /\bmigrations\.([A-Z]\w+)\s*\(/g
  let m: RegExpExecArray | null
  while ((m = pattern.exec(text))) {
    const name = m[1]!
    if (name === 'Migration') continue
    const open = m.index + m[0].length - 1
    const close = closeParen(text, open)
    if (close === -1) break
    pattern.lastIndex = close + 1
    pieces.push(
      ...djangoCall(
        text,
        name,
        text.slice(m.index, close + 1),
        splitTop(text.slice(open + 1, close)),
      ),
    )
  }
  return pieces
}

type CodeFormat = 'kysely' | 'alembic'

const UP_START: Record<CodeFormat, RegExp> = {
  kysely: /export\s+(?:async\s+)?function\s+up\b|export\s+const\s+up\b/,
  alembic: /^def\s+upgrade\b/m,
}

const UP_STOP: Record<CodeFormat, RegExp> = {
  kysely: /export\s+(?:async\s+)?function\s+down\b|export\s+const\s+down\b/,
  alembic: /^def\s+downgrade\b/m,
}

/** The text of the up step of a file, or null when the file has no up step. */
function upBody(text: string, format: CodeFormat): string | null {
  const from = UP_START[format].exec(text)
  if (!from) return null
  const afterStart = text.slice(from.index + from[0].length)
  const to = UP_STOP[format].exec(afterStart)
  // The up step can come after the down step.
  return to ? afterStart.slice(0, to.index) : afterStart
}

/** The calls of the up step that the explainer finds. It is a new object for each scan. */
const codePattern = (format: CodeFormat): RegExp =>
  format === 'kysely'
    ? /\bsql\.raw\s*\(|\bsql\s*`|\bdb\s*\.\s*schema\b[^\n]*|\bdb\s*\.\s*(?:insertInto|updateTable|deleteFrom)\b[^\n]*/g
    : /\b(?:\w+\.exec_driver_sql|op\.execute|\w+\.execute)\s*\(|\bop\.(?!get_bind\b|get_context\b|execute\b)\w+\s*\(/g

/** The pieces of a call with parentheses: SQL when it runs SQL, and unknown for the rest. */
function codeCall(found: string, call: string, args: string): Piece[] {
  if (/sql\.raw|exec_driver_sql|execute/.test(found)) {
    return codeSql(call, splitTop(args)[0] ?? '')
  }
  return [
    {
      type: 'unknown',
      statement: oneLine(call),
      why: 'The explainer has no rule for this call of the Alembic operations.',
    },
  ]
}

/** The SQL calls of a Kysely or an Alembic migration that the compiler writes. */
function codePieces(text: string, format: CodeFormat): Piece[] {
  const body = upBody(text, format)
  if (body === null) {
    return [
      {
        type: 'unknown',
        statement: oneLine(text).slice(0, 200),
        why: 'The file has no up step that the explainer can find.',
      },
    ]
  }
  const pieces: Piece[] = []
  const pattern = codePattern(format)
  let m: RegExpExecArray | null
  while ((m = pattern.exec(body))) {
    const found = m[0]
    if (!found.endsWith('(')) {
      pieces.push({
        type: 'unknown',
        statement: oneLine(found),
        why: 'The explainer reads only the sql.raw calls of a Kysely migration. It does not build the SQL of the query builder.',
      })
      continue
    }
    const open = m.index + found.length - 1
    const close = closeParen(body, open)
    if (close === -1) break
    pattern.lastIndex = close + 1
    pieces.push(...codeCall(found, body.slice(m.index, close + 1), body.slice(open + 1, close)))
  }
  return pieces
}

const CODE_MIGRATORS: readonly string[] = ['rails', 'django', 'kysely', 'alembic']

/** How to know the format of a file from its text, when the caller names no migrator. */
const FORMAT_MARKS: [RegExp, ExplainFormat][] = [
  [/ActiveRecord::Migration/, 'rails'],
  [/\bmigrations\.Migration\b/, 'django'],
  [/^from alembic import|^def upgrade\(/m, 'alembic'],
  [/from ['"]kysely['"]|Kysely</, 'kysely'],
]

function formatOf(text: string, migrator: ExplainMigrationOptions['migrator']): ExplainFormat {
  if (migrator !== undefined) {
    return CODE_MIGRATORS.includes(migrator) ? (migrator as ExplainFormat) : 'sql'
  }
  return FORMAT_MARKS.find(([mark]) => mark.test(text))?.[1] ?? 'sql'
}

/** The pieces of the text of a migration file, for each format. */
function filePieces(text: string, format: ExplainFormat): Piece[] {
  if (format === 'rails') return railsPieces(text)
  if (format === 'django') return djangoPieces(text)
  if (format === 'sql') return sqlPieces(text)
  return codePieces(text, format as CodeFormat)
}

/** The rules of `lintMigration` as findings of a Rails or a Django file. */
function lintFindings(text: string, migrator: LintMigrator): ExplainFinding[] {
  return lintMigration(text, migrator).findings.map(item => ({
    code: item.code,
    severity: item.allowed ? 'info' : 'error',
    message: item.allowed ? `${item.message} A benchdog:allow comment permits it.` : item.message,
    source: 'lint',
    rule: item.code,
  }))
}

/** The record of one piece of a file. */
function explainPiece(piece: Piece, dialect: Dialect, context: Context): Explanation {
  if (piece.type === 'unknown') return finish(piece.statement, unknownDraft(piece.why))
  if (piece.type === 'draft') return finish(piece.statement, piece.draft(dialect))
  const draft = explainSql(piece.sql, dialect, context)
  const mapped = piece.statement === piece.sql || piece.statement === clean(piece.sql)
  return finish(
    piece.statement,
    piece.adjust ? piece.adjust(draft) : draft,
    mapped ? undefined : piece.sql,
  )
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
  const context = newContext()
  if (typeof input !== 'string') {
    const pieces: Piece[] = input.map(sql => ({ type: 'sql', statement: clean(sql), sql }))
    return {
      dialect,
      format: 'statements',
      statements: pieces.map(piece => explainPiece(piece, dialect, context)),
      findings: [],
    }
  }
  const format = formatOf(input, options.migrator)
  const findings = format === 'rails' || format === 'django' ? lintFindings(input, format) : []
  const statements = filePieces(input, format).map(piece => explainPiece(piece, dialect, context))
  return { dialect, format, statements, findings }
}
