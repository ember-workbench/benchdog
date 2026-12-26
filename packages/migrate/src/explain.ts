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

/**
 * The index after the string that starts at `at`, or -1 when the string has no end. Two quotes
 * are one quote in the string. In MySQL, and in an `E'...'` string of PostgreSQL, a backslash
 * takes the next character.
 */
function stringEnd(sql: string, at: number, dialect?: Dialect): number {
  const quote = sql[at]!
  const escapes =
    dialect === 'mysql' ||
    (quote === "'" && /(?:^|[^\w$])E$/i.test(sql.slice(Math.max(0, at - 2), at)))
  let i = at + 1
  while (i < sql.length) {
    if (escapes && sql[i] === '\\') i += 2
    else if (sql[i] !== quote) i++
    else if (sql[i + 1] === quote) i += 2
    else return i + 1
  }
  return -1
}

/**
 * The index after the name in quotes that starts at `at`, or -1 when it has no end. In MySQL, a
 * text in double quotes can also be a string.
 */
function nameEnd(sql: string, at: number, dialect?: Dialect): number {
  if (dialect === 'mysql' && sql[at] === '"') return stringEnd(sql, at, dialect)
  const end = sql.indexOf(sql[at]!, at + 1)
  return end === -1 ? -1 : end + 1
}

/**
 * The statement with no comments, with each string as `'?'` and each dollar-quoted body as
 * `$$`, and with one space between words. The rules match this form.
 */
function skeleton(sql: string, dialect?: Dialect): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const rest = sql.slice(i)
    if (rest.startsWith('--') || (dialect === 'mysql' && rest.startsWith('#'))) {
      const end = sql.indexOf('\n', i)
      i = end === -1 ? sql.length : end
      continue
    }
    if (rest.startsWith('/*')) {
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? sql.length : end + 2
      out += ' '
      continue
    }
    const dollar = DOLLAR.exec(rest)
    if (dollar) {
      const end = sql.indexOf(dollar[0], i + dollar[0].length)
      i = end === -1 ? sql.length : end + dollar[0].length
      out += ' $$ '
      continue
    }
    const char = sql[i]!
    if (char === "'") {
      const end = stringEnd(sql, i, dialect)
      i = end === -1 ? sql.length : end
      out += "'?'"
      continue
    }
    if (char === '"' || char === '`') {
      const end = nameEnd(sql, i, dialect)
      const stop = end === -1 ? sql.length : end
      const text = sql.slice(i, stop)
      // In MySQL, a text in double quotes is a name or a string. A name has no backslash.
      out += dialect === 'mysql' && char === '"' && text.includes('\\') ? "'?'" : text
      i = stop
      continue
    }
    out += char
    i++
  }
  return out
    .replace(/\s+/g, ' ')
    .replace(/[;\s]+$/, '')
    .trim()
}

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
    } else if (char === '"' || char === '`' || char === "'") quote = char
    else if (char === '(' || char === '[') depth++
    else if (char === ')' || char === ']') depth--
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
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

/**
 * The lock of a statement. `level` is the lock that PostgreSQL takes. The other engines have
 * one rule each for a schema change, a data change and a read.
 */
function lock(
  dialect: Dialect,
  level: PgLevel,
  name: string,
  why: string,
  table?: string,
): ExplainLocks {
  const on = table === undefined ? {} : { table }
  if (level === 'none') {
    return {
      level: 'none',
      blocksReads: false,
      blocksWrites: false,
      why,
      source: 'rule',
      rule: name,
    }
  }
  if (dialect === 'postgres') {
    const waits = PG_LOCKS[level]!
    return {
      level,
      blocksReads: waits.reads,
      blocksWrites: waits.writes,
      ...on,
      why,
      source: 'rule',
      rule: name,
    }
  }
  const read = level === 'ACCESS SHARE' || level === 'ROW SHARE'
  const data = level === 'ROW EXCLUSIVE'
  if (dialect === 'sqlite') {
    if (read) {
      return {
        level: 'SHARED',
        blocksReads: false,
        blocksWrites: false,
        ...on,
        why: 'SQLite: a read takes a shared lock on the database file.',
        source: 'rule',
        rule: 'sqlite_shared_read',
      }
    }
    return {
      level: 'DATABASE WRITE LOCK',
      blocksReads: 'unknown',
      blocksWrites: true,
      ...on,
      why: 'SQLite has one writer for the database file. Each other writer waits. In WAL mode a reader does not wait. In the other journal modes a reader waits for the commit.',
      source: 'rule',
      rule: 'sqlite_single_writer',
    }
  }
  if (read || data) {
    return {
      level: read ? 'none' : 'ROW LOCKS',
      blocksReads: false,
      blocksWrites: false,
      ...on,
      why: read
        ? 'MySQL (InnoDB): a plain read takes no row lock.'
        : 'MySQL (InnoDB): the statement locks the rows that it changes, not the table. A write to one of these rows waits.',
      source: 'rule',
      rule: read ? 'mysql_innodb_plain_read' : 'mysql_innodb_row_locks',
    }
  }
  return {
    level: 'unknown',
    blocksReads: 'unknown',
    blocksWrites: 'unknown',
    ...on,
    why: 'MySQL takes an exclusive metadata lock for a part of each schema change. The time that reads and writes wait depends on the version, the storage engine and the ALGORITHM. The explainer does not know them.',
    source: 'rule',
    rule: 'mysql_online_ddl_varies',
  }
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

const DEFAULT_LITERAL =
  /\bDEFAULT\s+(?:'\?'(?:\s*::\s*[\w ."()]+?)?|[-+]?\d+(?:\.\d+)?|TRUE|FALSE|NULL)(?=\s*(?:$|,|\)|NOT\b|NULL\b|CHECK\b|REFERENCES\b|UNIQUE\b|PRIMARY\b|CONSTRAINT\b|COLLATE\b))/i

function addColumn(dialect: Dialect, table: string, text: string): Draft {
  // The rules read the type and the options only: a column can have the name `default`.
  const definition = text.replace(new RegExp(`^${ID}\\s*`), '')
  const notNull = /\bNOT\s+NULL\b/i.test(definition)
  const hasDefault = /\bDEFAULT\b/i.test(definition)
  const literal = DEFAULT_LITERAL.test(definition)
  const serial = /^(?:small|big)?serial\b/i.test(definition)
  const generated = /\bGENERATED\b/i.test(definition)
  const findings: ExplainFinding[] = []

  let rewrite: ExplainFact<Tri>
  if (dialect === 'mysql') {
    rewrite = noRewrite(dialect, '', '')
  } else if (dialect === 'sqlite') {
    rewrite = rule<Tri>(
      false,
      'sqlite_add_column_no_rewrite',
      'SQLite: ADD COLUMN changes the schema text only. It does not write the rows.',
    )
  } else if (serial || generated) {
    rewrite = rule<Tri>(
      serial || /\b(?:STORED|IDENTITY)\b/i.test(definition) ? true : 'unknown',
      'pg_add_column_computed_rewrites',
      'PostgreSQL: a serial, an identity or a stored generated column needs a value for each row. The table is written again.',
    )
  } else if (hasDefault && !literal) {
    rewrite = rule<Tri>(
      'unknown',
      'pg_add_column_default_volatility',
      'PostgreSQL: a default that is volatile (for example random() or clock_timestamp()) writes the table again. The explainer does not know the volatility of this expression.',
    )
  } else {
    rewrite = rule<Tri>(
      false,
      hasDefault ? 'pg_add_column_constant_default' : 'pg_add_column_no_default',
      hasDefault
        ? 'PostgreSQL 11 and later: a constant default is in the catalog. The rows stay as they are.'
        : 'PostgreSQL: a column with no default is in the catalog only. The rows stay as they are.',
    )
  }
  if (notNull && !hasDefault && !serial && !generated) {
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
  if (dialect === 'postgres') findings.push(LOCK_QUEUE)
  if (dialect === 'mysql') findings.push(IMPLICIT_COMMIT)
  return {
    kind: 'add_column',
    table,
    locks: lock(
      dialect,
      'ACCESS EXCLUSIVE',
      'pg_alter_table_access_exclusive',
      'PostgreSQL: ALTER TABLE ... ADD COLUMN takes an ACCESS EXCLUSIVE lock. The lock is short when there is no rewrite.',
    ),
    rewrite,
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
    nMinusOne:
      notNull && !hasDefault && !serial && !generated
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
    findings,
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

function addConstraint(dialect: Dialect, table: string, text: string, context: Context): Draft {
  const named = new RegExp(`^ADD\\s+CONSTRAINT\\s+(${ID})\\s+(.*)$`, 'i').exec(text)
  const body = named ? named[2]! : text.replace(/^ADD\s+/i, '')
  const notValid = /\bNOT\s+VALID\b/i.test(body)
  const type = /^CHECK\b/i.test(body)
    ? 'check'
    : /^FOREIGN\s+KEY\b/i.test(body)
      ? 'foreign_key'
      : /^UNIQUE\b/i.test(body)
        ? 'unique'
        : /^PRIMARY\s+KEY\b/i.test(body)
          ? 'primary_key'
          : 'other'
  if (type === 'other')
    return { ...unknownDraft('The explainer has no rule for this constraint.'), table }
  if (type === 'check' && named) {
    const column = new RegExp(`^CHECK\\s*\\(\\s*(${ID})\\s+IS\\s+NOT\\s+NULL\\s*\\)`, 'i').exec(
      body,
    )
    if (column) {
      context.notNullChecks.set(`${table}.${bare(named[1]!)}`, {
        column: bare(column[1]!),
        valid: !notValid,
      })
    }
  }
  const findings: ExplainFinding[] = []
  let locks: ExplainLocks
  if (type === 'foreign_key') {
    locks = lock(
      dialect,
      'SHARE ROW EXCLUSIVE',
      'pg_add_foreign_key_share_row_exclusive',
      'PostgreSQL: ADD FOREIGN KEY takes a SHARE ROW EXCLUSIVE lock on the table and on the table that it refers to.',
    )
  } else {
    locks = lock(
      dialect,
      'ACCESS EXCLUSIVE',
      'pg_alter_table_access_exclusive',
      'PostgreSQL: ADD CONSTRAINT takes an ACCESS EXCLUSIVE lock.',
    )
    if (dialect === 'postgres') findings.push(LOCK_QUEUE)
  }
  if (dialect === 'sqlite') findings.push(UNSUPPORTED_SQLITE)
  if (dialect === 'mysql') findings.push(IMPLICIT_COMMIT)
  if (type === 'check' || type === 'foreign_key') {
    findings.push(
      notValid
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
    )
  } else if (!/\bUSING\s+INDEX\b/i.test(body)) {
    findings.push(
      finding(
        'constraint_builds_index',
        'warning',
        'The engine builds a unique index while it holds the lock. On PostgreSQL, make the index with CREATE UNIQUE INDEX CONCURRENTLY first, then add the constraint with USING INDEX.',
      ),
    )
  }
  return {
    kind: 'add_constraint',
    table,
    locks,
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
    findings,
  }
}

/** One action of ALTER TABLE: the text after the table name, to the next comma. */
function alterAction(dialect: Dialect, table: string, action: string, context: Context): Draft {
  let m: RegExpExecArray | null

  if (/^ADD\s+(?:CONSTRAINT|CHECK|FOREIGN\s+KEY|UNIQUE|PRIMARY\s+KEY)\b/i.test(action)) {
    return addConstraint(dialect, table, action, context)
  }
  if (/^ADD\s+(?:INDEX|KEY|FULLTEXT|SPATIAL|PARTITION)\b/i.test(action)) {
    return { ...unknownDraft('The explainer has no rule for this form of ALTER TABLE.'), table }
  }
  if ((m = /^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(.+)$/i.exec(action))) {
    return addColumn(dialect, table, m[1]!)
  }
  if ((m = new RegExp(`^VALIDATE\\s+CONSTRAINT\\s+(${ID})$`, 'i').exec(action))) {
    const check = context.notNullChecks.get(`${table}.${bare(m[1]!)}`)
    if (check) check.valid = true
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
  if (
    (m = new RegExp(
      `^DROP\\s+CONSTRAINT\\s+(?:IF\\s+EXISTS\\s+)?(${ID})(?:\\s+(?:CASCADE|RESTRICT))?$`,
      'i',
    ).exec(action))
  ) {
    // The CHECK is gone, so it does not prove NOT NULL for a later statement.
    context.notNullChecks.delete(`${table}.${bare(m[1]!)}`)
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
  if (
    /^DROP\s+(?:PRIMARY\s+KEY|FOREIGN\s+KEY|INDEX|KEY|PARTITION|DEFAULT|NOT\s+NULL|IDENTITY|EXPRESSION)\b/i.test(
      action,
    )
  ) {
    return { ...unknownDraft('The explainer has no rule for this form of ALTER TABLE.'), table }
  }
  if (
    new RegExp(
      `^DROP\\s+(?:COLUMN\\s+)?(?:IF\\s+EXISTS\\s+)?${ID}(?:\\s+(?:CASCADE|RESTRICT))?$`,
      'i',
    ).test(action)
  ) {
    return dropColumn(dialect, table)
  }
  if (/^RENAME\s+(?:CONSTRAINT|INDEX|KEY)\b/i.test(action)) {
    return { ...unknownDraft('The explainer has no rule for this form of ALTER TABLE.'), table }
  }
  if (new RegExp(`^RENAME\\s+(?:TO|AS)\\s+${NAME}$`, 'i').test(action)) {
    // A later table with the old name is not temporary.
    context.temp.delete(table)
    return catalogChange(dialect, 'rename_table', table, {
      reversible: rule<Tri>(true, 'rename_reversible', 'A second rename puts the old name back.'),
      dataLoss: NO_LOSS,
      nMinusOne: {
        compatible: false,
        why: 'Old code that uses the old name of the table fails.',
        rule: 'rename_breaks_old_code',
      },
    })
  }
  if (new RegExp(`^RENAME\\s+(?:COLUMN\\s+)?${ID}\\s+TO\\s+${ID}$`, 'i').test(action)) {
    return catalogChange(dialect, 'rename_column', table, {
      reversible: rule<Tri>(true, 'rename_reversible', 'A second rename puts the old name back.'),
      dataLoss: NO_LOSS,
      nMinusOne: {
        compatible: false,
        why: 'Old code that uses the old name of the column fails.',
        rule: 'rename_breaks_old_code',
      },
    })
  }
  if ((m = new RegExp(`^ALTER\\s+(?:COLUMN\\s+)?(${ID})\\s+(.+)$`, 'i').exec(action))) {
    const column = bare(m[1]!)
    const change = m[2]!
    const unsupported = dialect === 'sqlite' ? [UNSUPPORTED_SQLITE] : []
    if (/^(?:SET\s+DATA\s+)?TYPE\b/i.test(change)) {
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
    if (/^SET\s+NOT\s+NULL$/i.test(change)) {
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
    if (/^DROP\s+NOT\s+NULL$/i.test(change)) {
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
    if (/^SET\s+DEFAULT\b/i.test(change)) {
      return catalogChange(dialect, 'set_default', table, {
        reversible: rule<Tri>(
          true,
          'default_is_catalog',
          'The default is in the catalog only. A second statement puts the old default back.',
        ),
        dataLoss: NO_LOSS,
        nMinusOne: {
          compatible: true,
          why: 'The default is used only for a new row that has no value for the column.',
          rule: 'default_for_new_rows',
        },
        findings: unsupported,
      })
    }
    if (/^DROP\s+DEFAULT$/i.test(change)) {
      return catalogChange(dialect, 'drop_default', table, {
        reversible: rule<Tri>(
          true,
          'default_is_catalog',
          'The default is in the catalog only. A second statement puts the old default back.',
        ),
        dataLoss: NO_LOSS,
        nMinusOne: {
          compatible: 'unknown',
          why: 'Old code that does not write the column gets NULL. That fails when the column is NOT NULL. The explainer does not know what the old code writes.',
          rule: 'default_removed',
        },
        findings: unsupported,
      })
    }
    return { ...unknownDraft('The explainer has no rule for this form of ALTER COLUMN.'), table }
  }
  if (/^(?:MODIFY|CHANGE)\b/i.test(action)) {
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
  return { ...unknownDraft('The explainer has no rule for this form of ALTER TABLE.'), table }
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
  locks: lock(
    dialect,
    'ACCESS SHARE',
    'benchdog_ledger_guard',
    'The ledger guard reads one row of the ledger. It fails when the migration is not in the cleanup_merged phase.',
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

function dml(
  dialect: Dialect,
  kind: 'insert' | 'update' | 'delete',
  table: string,
  s: string,
): Draft {
  const findings = [DATA_CHANGE]
  if (kind !== 'insert' && !/\bWHERE\b/i.test(outside(s))) {
    findings.push(
      finding(
        'all_rows',
        'warning',
        'The statement has no WHERE. It locks each row of the table until the transaction ends. A write to the table waits for that time.',
      ),
    )
  }
  // A REPLACE removes the old row with the same key.
  const upsert =
    kind === 'insert' &&
    /^(?:INSERT\s+OR\s+)?REPLACE\b|\bON\s+(?:CONFLICT\b.*\bDO\s+UPDATE|DUPLICATE\s+KEY\s+UPDATE)\b/i.test(
      s,
    )
  const unknownWhy =
    'It depends on the rows and on the code. The explainer reads the statement only.'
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
    reversible:
      kind === 'insert' && !upsert
        ? rule<Tri>(
            'unknown',
            'insert_back_depends',
            'A DELETE of the new rows is the way back. The statement does not say how to find them.',
          )
        : rule<Tri>(false, 'old_values_not_kept', 'The statement does not keep the old values.'),
    dataLoss:
      kind === 'delete'
        ? { risk: 'high', why: 'The statement removes rows.', rule: 'delete_removes_rows' }
        : kind === 'insert' && !upsert
          ? { risk: 'none', why: 'An INSERT changes no row that is there.', rule: 'add_only' }
          : {
              risk: 'unknown',
              why: 'The statement writes new values over old values. The explainer does not know if another column still has the old values.',
              rule: 'overwrite_depends',
            },
    nMinusOne: { compatible: 'unknown', why: unknownWhy, rule: 'data_change_depends' },
    findings,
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
  if (/^bdm_guard_/.test(table)) return true
  const schema = name.match(new RegExp(ID, 'g'))!.length > 1
  return context.temp.has(table) && (!schema || /^"?pg_temp/i.test(name))
}

/** The record of one statement, with what the statements before it made. */
function explainSql(sql: string, dialect: Dialect, context: Context): Draft {
  const s = skeleton(sql, dialect)
  let m: RegExpExecArray | null
  const ddlFindings = (strong: boolean): ExplainFinding[] => [
    ...(dialect === 'postgres' && strong ? [LOCK_QUEUE] : []),
    ...(dialect === 'mysql' ? [IMPLICIT_COMMIT] : []),
  ]

  if (s === '') return unknownDraft('The statement is empty.')

  if (/^DO\b/i.test(s)) {
    if (
      /benchdog_migrations/.test(sql) &&
      /RAISE\s+EXCEPTION/i.test(sql) &&
      !/\b(?:UPDATE|INSERT|DELETE|ALTER|DROP|CREATE|TRUNCATE|EXECUTE)\b/i.test(
        sql.replace(/'(?:[^']|'')*'/g, "''"),
      )
    ) {
      return LEDGER_GUARD(dialect)
    }
    const why = 'A DO block runs code. The explainer does not read the code of a block.'
    return {
      ...unknownDraft(why),
      kind: 'do_block',
      findings: [finding('opaque_code', 'warning', `${why} A person must read it.`)],
    }
  }

  if (TRANSACTION.test(s)) {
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

  if (
    (m = new RegExp(`^CREATE\\s+(OR\\s+REPLACE\\s+)?(?:FUNCTION|PROCEDURE)\\s+(${NAME})`, 'i').exec(
      s,
    ))
  ) {
    const replace = m[1] !== undefined
    return {
      kind: 'create_function',
      locks: lock(
        dialect,
        'none',
        'function_no_table_lock',
        'A function is not a table. The statement locks no table.',
      ),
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
  if (new RegExp(`^DROP\\s+(?:FUNCTION|PROCEDURE)\\s+(?:IF\\s+EXISTS\\s+)?${NAME}`, 'i').test(s)) {
    return {
      kind: 'drop_function',
      locks: lock(
        dialect,
        'none',
        'function_no_table_lock',
        'A function is not a table. The statement locks no table.',
      ),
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

  if (
    (m = new RegExp(
      `^CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?(?:TEMP(?:ORARY)?\\s+)?TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${NAME}\\s+.*?\\bON\\s+(${NAME})`,
      'i',
    ).exec(s))
  ) {
    return {
      kind: 'create_trigger',
      table: bare(m[1]!),
      locks: lock(
        dialect,
        'SHARE ROW EXCLUSIVE',
        'pg_create_trigger_share_row_exclusive',
        'PostgreSQL: CREATE TRIGGER takes a SHARE ROW EXCLUSIVE lock on the table. Reads go on. A write waits for the short time of the statement.',
      ),
      rewrite: noRewrite(
        dialect,
        'trigger_no_rewrite',
        'A trigger does not write the rows that are there.',
      ),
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
      findings: ddlFindings(false),
    }
  }
  if (
    (m = new RegExp(
      `^DROP\\s+TRIGGER\\s+(?:IF\\s+EXISTS\\s+)?${NAME}(?:\\s+ON\\s+(${NAME}))?`,
      'i',
    ).exec(s))
  ) {
    return {
      kind: 'drop_trigger',
      ...(m[1] ? { table: bare(m[1]) } : {}),
      locks: lock(
        dialect,
        'ACCESS EXCLUSIVE',
        'pg_drop_trigger_access_exclusive',
        'PostgreSQL: DROP TRIGGER takes an ACCESS EXCLUSIVE lock on the table. The lock is short.',
      ),
      rewrite: noRewrite(
        dialect,
        'trigger_no_rewrite',
        'A trigger does not write the rows that are there.',
      ),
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
      findings: ddlFindings(true),
    }
  }

  if (
    (m = new RegExp(
      `^CREATE\\s+(UNIQUE\\s+)?(?:FULLTEXT\\s+|SPATIAL\\s+)?INDEX\\s+(CONCURRENTLY\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:${NAME}\\s+)?ON\\s+(?:ONLY\\s+)?(${NAME})`,
      'i',
    ).exec(s))
  ) {
    const unique = m[1] !== undefined
    const concurrently = m[2] !== undefined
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
        finding(
          'unique_can_fail',
          'info',
          'The statement fails when two rows have the same value.',
        ),
      )
    }
    if (dialect === 'mysql') findings.push(IMPLICIT_COMMIT)
    return {
      kind: 'create_index',
      table: bare(m[3]!),
      locks: concurrently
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
          ),
      rewrite: noRewrite(
        dialect,
        'index_no_rewrite',
        'The engine reads the table to build the index. It does not write the table again.',
      ),
      reversible: rule<Tri>(
        true,
        'object_with_no_data',
        'DROP INDEX removes it. It holds no data.',
      ),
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
      findings,
    }
  }
  if (
    (m = new RegExp(
      `^DROP\\s+INDEX\\s+(CONCURRENTLY\\s+)?(?:IF\\s+EXISTS\\s+)?${NAME}(?:\\s+ON\\s+(${NAME}))?`,
      'i',
    ).exec(s))
  ) {
    const concurrently = m[1] !== undefined
    return {
      kind: 'drop_index',
      ...(m[2] ? { table: bare(m[2]) } : {}),
      locks: concurrently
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
          ),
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
        ...ddlFindings(!concurrently),
      ],
    }
  }

  if (
    (m = new RegExp(
      `^CREATE\\s+(?:(GLOBAL\\s+|LOCAL\\s+)?(TEMP(?:ORARY)?)\\s+|UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${NAME})\\s*(.*)$`,
      'i',
    ).exec(s))
  ) {
    const table = bare(m[3]!)
    const temporary = m[2] !== undefined
    const rest = m[4]!
    if (
      /^AS\b/i.test(rest) ||
      /\)\s*AS\s+(?:SELECT|WITH|TABLE|VALUES)\b/i.test(rest) ||
      /^(?:LIKE|PARTITION\s+OF)\b/i.test(rest)
    ) {
      return {
        ...unknownDraft(
          'The explainer has no rule for a CREATE TABLE that copies rows or a definition.',
        ),
        table,
      }
    }
    if (temporary) context.temp.add(table)
    if (temporary && /^bdm_guard_/.test(table)) return LEDGER_GUARD(dialect, table)
    const references = [...rest.matchAll(new RegExp(`\\bREFERENCES\\s+(${NAME})`, 'gi'))].map(
      match => bare(match[1]!),
    )
    return {
      kind: 'create_table',
      table,
      locks:
        references.length > 0
          ? lock(
              dialect,
              'SHARE ROW EXCLUSIVE',
              'pg_add_foreign_key_share_row_exclusive',
              'PostgreSQL: a foreign key takes a SHARE ROW EXCLUSIVE lock on the table that it refers to. A write to that table waits for the short time of the statement.',
              references.join(', '),
            )
          : dialect === 'sqlite' && !temporary
            ? lock(dialect, 'ACCESS EXCLUSIVE', '', '')
            : lock(
                dialect,
                'none',
                'new_table_no_lock',
                'The table is new. No query uses it, and the statement locks no other table.',
              ),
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
  if (
    (m = new RegExp(
      `^DROP\\s+(?:TEMPORARY\\s+)?TABLE\\s+(?:IF\\s+EXISTS\\s+)?(${NAME}(?:\\s*,\\s*${NAME})*)`,
      'i',
    ).exec(s))
  ) {
    // The record is for the first table that is not temporary, when the list has one.
    const names = splitTop(m[1]!)
    const temporary = names.filter(name => isTemporary(name, context))
    const lasting = names.find(name => !temporary.includes(name))
    const table = bare(lasting ?? names[0]!)
    // A later table with the same name is not temporary.
    for (const name of temporary) context.temp.delete(bare(name))
    if (lasting === undefined) {
      if (!/^(?:CASCADE|RESTRICT)?$/i.test(s.slice(m[0].length).trim())) {
        return { ...unknownDraft('The explainer cannot read each name of this DROP TABLE.'), table }
      }
      if (/^bdm_guard_/.test(table)) return LEDGER_GUARD(dialect, table)
      const why = 'The table is a temporary table that this migration made.'
      return {
        kind: 'drop_table',
        table,
        locks: lock(dialect, 'none', 'temporary_table', why),
        rewrite: rule<Tri>(false, 'temporary_table', why),
        reversible: rule<Tri>(true, 'temporary_table', why),
        dataLoss: { risk: 'none', why, rule: 'temporary_table' },
        nMinusOne: { compatible: true, why, rule: 'temporary_table' },
      }
    }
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
      findings: ddlFindings(true),
    }
  }
  if ((m = new RegExp(`^TRUNCATE\\s+(?:TABLE\\s+)?(?:ONLY\\s+)?(${NAME})`, 'i').exec(s))) {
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
      findings: [DATA_CHANGE, ...ddlFindings(true)],
    }
  }

  if (
    (m = new RegExp(
      `^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(${NAME})\\s*\\*?\\s+(.+)$`,
      'i',
    ).exec(s))
  ) {
    const table = bare(m[1]!)
    const drafts = splitTop(m[2]!).map(action => alterAction(dialect, table, action, context))
    return mergeDrafts(table, drafts)
  }

  if (
    (m = new RegExp(`^INSERT\\s+(?:IGNORE\\s+)?(?:OR\\s+\\w+\\s+)?INTO\\s+(${NAME})`, 'i').exec(
      s,
    )) ||
    (m = new RegExp(`^REPLACE\\s+INTO\\s+(${NAME})`, 'i').exec(s))
  ) {
    const table = bare(m[1]!)
    if (isTemporary(m[1]!, context)) {
      if (/^bdm_guard_/.test(table)) return LEDGER_GUARD(dialect, table)
      const why = 'The table is a temporary table that this migration made.'
      return {
        ...dml(dialect, 'insert', table, s),
        locks: lock(dialect, 'none', 'temporary_table', why),
        dataLoss: { risk: 'none', why, rule: 'temporary_table' },
        nMinusOne: { compatible: true, why, rule: 'temporary_table' },
        findings: [],
      }
    }
    return dml(dialect, 'insert', table, s)
  }
  if ((m = new RegExp(`^UPDATE\\s+(?:ONLY\\s+)?(${NAME})\\s.*\\bSET\\b`, 'i').exec(s))) {
    return dml(dialect, 'update', bare(m[1]!), s)
  }
  if ((m = new RegExp(`^DELETE\\s+FROM\\s+(?:ONLY\\s+)?(${NAME})`, 'i').exec(s))) {
    return dml(dialect, 'delete', bare(m[1]!), s)
  }
  if (/^SELECT\b/i.test(s) && !/\bINTO\b/i.test(s)) {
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

/**
 * The number of blocks that are open after a part of a routine: the text to its next `;`. `open`
 * is the number before the part, and null for the part with the head of the routine. `begin` and
 * `end` can also be the names of columns, so only a BEGIN with a statement after it opens a
 * block, and only an END at the start of a part, or right after BEGIN, closes one.
 */
function openBlocks(words: string[], open: number | null): number {
  let blocks = open ?? 0
  let inBody = open !== null
  let empty = false
  words.forEach((word, i) => {
    const before = words[i - 1] ?? ''
    const next = words[i + 1] ?? ''
    if (word === 'BEGIN' && (BODY_START.has(next) || words[i + 2] === ':')) {
      const opens = inBody
        ? i === 0 || BEFORE_STATEMENT.test(before) || words.slice(0, i).includes('HANDLER')
        : !BEFORE_NAME.test(before)
      if (opens) blocks++
      if (opens) inBody = true
      empty = opens
      return
    }
    // END IF, END CASE and the others close a statement, not a block.
    const closes = word === 'END' && !/^(?:IF|CASE|LOOP|WHILE|REPEAT|FOR)$/.test(next)
    if (closes && blocks > 0 && (i === 0 || empty)) blocks--
    empty = false
  })
  return blocks
}

/** The index after a string, a comment or a body that starts at `at`, or `at` for other text. */
function skipQuoted(text: string, at: number, dialect?: Dialect): number {
  const rest = text.slice(at, at + 2)
  const after = (mark: string, from: number): number => {
    const end = text.indexOf(mark, from)
    return end === -1 ? -1 : end + mark.length
  }
  // A comment with no end goes to the end of the text.
  const comment = rest === '--' || (dialect === 'mysql' && rest[0] === '#')
  if (comment || rest === '/*') {
    const end = comment ? after('\n', at) : after('*/', at + 2)
    return end === -1 ? text.length : end
  }
  let end = at
  let mark = 1
  if (rest[0] === "'") {
    end = stringEnd(text, at, dialect)
  } else if (rest[0] === '"' || rest[0] === '`') {
    end = nameEnd(text, at, dialect)
  } else if (rest[0] === '$') {
    const tag = DOLLAR.exec(text.slice(at))?.[0]
    if (tag) {
      mark = tag.length
      end = after(tag, at + mark)
    }
  }
  // With no end, the mark is only a character. So no statement after it is lost.
  return end === -1 ? at + mark : end
}

/** The statements of a SQL text, at each `;` that is not in a string, a comment or a body. */
function splitStatements(text: string, dialect?: Dialect): string[] {
  const out: string[] = []
  /** The start of the statement, and the start of its part after the last `;`. */
  let start = 0
  let part = 0
  /** For a routine: its blocks that are open, and its first `;`. */
  let open: number | null = null
  let first = -1
  let i = 0
  /** Ends the statement at `end`, and goes on after it. */
  const push = (end: number): void => {
    const statement = clean(text.slice(start, end))
    if (skeleton(statement, dialect) !== '') out.push(statement)
    start = part = i = end + 1
    open = null
    first = -1
  }
  while (i <= text.length) {
    if (i < text.length && text[i] !== ';') {
      const next = skipQuoted(text, i, dialect)
      i = next === i ? i + 1 : next
      continue
    }
    const read = skeleton(text.slice(part, i), dialect)
    const routine = ROUTINE.test(read)
    if (open === null && !routine) {
      push(i)
      continue
    }
    // A routine has no other routine in it. So a CREATE of one shows that the body has no end.
    const blocks: number = open !== null && routine ? -1 : openBlocks(bodyWords(read), open)
    if (blocks === 0) push(i)
    else if (blocks === -1 || i === text.length) {
      // The body has no end. Its first `;` ends the statement, so that no statement is lost.
      push(first === -1 ? i : first)
    } else {
      open = blocks
      if (first === -1) first = i
      part = ++i
    }
  }
  return out
}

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

function railsAddColumn(table: string, column: string, args: string[]): string | null {
  const type = rubyName(args[2])
  const nullable = rubyOption(args, 'null') ?? 'true'
  if (!type || !onlyOptions(args, 3) || !/^(?:true|false)$/.test(nullable)) return null
  const value = rubyOption(args, 'default')
  return [
    `ALTER TABLE ${q(table)} ADD COLUMN ${q(column)} ${type}`,
    ...(nullable === 'false' ? ['NOT NULL'] : []),
    ...(value === undefined || value === 'nil' ? [] : [sqlDefault(value)]),
  ].join(' ')
}

/** The SQL of a call that adds, validates or removes a CHECK constraint. */
function railsCheck(method: string, table: string, args: string[]): string | null {
  const option = rubyOption(args, 'name')
  const name = option && /^"\w+"$/.test(option) ? q(option.slice(1, -1)) : null
  if (method === 'add_check_constraint' && /^"[^"#]*"$/.test(args[1] ?? '')) {
    if (!onlyOptions(args, 2)) return null
    const constraint = name ? `CONSTRAINT ${name} ` : ''
    const valid = rubyOption(args, 'validate') === 'false' ? ' NOT VALID' : ''
    return `ALTER TABLE ${q(table)} ADD ${constraint}CHECK (${args[1]!.slice(1, -1)})${valid}`
  }
  if (!name) return null
  if (method === 'validate_check_constraint')
    return `ALTER TABLE ${q(table)} VALIDATE CONSTRAINT ${name}`
  if (method === 'remove_check_constraint') return `ALTER TABLE ${q(table)} DROP CONSTRAINT ${name}`
  return null
}

/** The SQL of a call of the Rails migration DSL, or null when the explainer has no rule for it. */
function railsSql(method: string, args: string[]): string | null {
  const table = rubyName(args[0])
  const column = rubyName(args[1])
  if (!table) return null
  if (method === 'remove_column' && column)
    return `ALTER TABLE ${q(table)} DROP COLUMN ${q(column)}`
  if (method === 'drop_table') return `DROP TABLE ${q(table)}`
  if (method === 'create_table') {
    // With `force` it also drops the table that is there. That stays unknown.
    const plain = onlyOptions(args, 1) && !rubyOption(args, 'force')
    return plain ? `CREATE TABLE ${q(table)} ()` : null
  }
  if (method === 'add_column' && column) return railsAddColumn(table, column, args)
  // A fourth argument also changes the rows that have NULL.
  if (method === 'change_column_null' && column && args.length === 3) {
    if (!/^(?:true|false)$/.test(args[2]!)) return null
    return `ALTER TABLE ${q(table)} ALTER COLUMN ${q(column)} ${args[2] === 'false' ? 'SET' : 'DROP'} NOT NULL`
  }
  return railsCheck(method, table, args)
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

/** The parts of a Rails migration: the `up` or the `change` method. */
function railsPieces(text: string, dialect: Dialect): Piece[] {
  const pieces: Piece[] = []
  const lines = text.split('\n')
  let found = false
  let inBody = false
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()
    const step = RAILS_STEP.exec(trimmed)
    if (step) {
      found = inBody = true
      if (step[1]) pieces.push({ type: 'unknown', statement: trimmed, why: NOT_ONE_CALL })
      i++
      continue
    }
    if (/^def\s+\w+/.test(trimmed) || trimmed === 'private') {
      inBody = false
      i++
      continue
    }
    if (!inBody || RAILS_IGNORE.test(trimmed)) {
      i++
      continue
    }
    if (!isOneCall(trimmed)) {
      pieces.push({ type: 'unknown', statement: trimmed, why: NOT_ONE_CALL })
      i++
      continue
    }
    const down = /^\w+\.down do\s*(?:#.*)?$/.test(trimmed) ? blockEnd(lines, i) : lines.length
    if (down < lines.length) {
      i = down + 1
      continue
    }
    const heredoc = /^execute\(?\s*<<[~-]?(['"]?)(\w+)['"]?\)?$/.exec(trimmed)
    if (heredoc) {
      let j = i + 1
      const body: string[] = []
      while (j < lines.length && lines[j]!.trim() !== heredoc[2]) body.push(lines[j++]!)
      const sql = body.join('\n')
      // Only a heredoc in single quotes keeps `#{` as text.
      const open = heredoc[1] !== "'" && sql.includes('#{')
      pieces.push(
        ...(open
          ? codeSql([trimmed, ...body].join('\n'), 'interpolation', dialect)
          : sqlPieces(sql, dialect)),
      )
      i = j + 1
      continue
    }
    const execute = /^execute[\s(]+(.+?)\)?$/.exec(trimmed)
    if (execute) {
      const value = execute[1]!
      // A Ruby string in double quotes can have an interpolation.
      pieces.push(...codeSql(trimmed, value.includes('#{') ? 'interpolation' : value, dialect))
      i++
      continue
    }
    if (/^Benchdog::Migrate\.guard!\(/.test(trimmed)) {
      pieces.push({ type: 'draft', statement: trimmed, draft: dialect => LEDGER_GUARD(dialect) })
      i++
      continue
    }
    if (/^Benchdog::Migrate\.contracted!\(/.test(trimmed)) {
      pieces.push({ type: 'draft', statement: trimmed, draft: LEDGER_UPDATE })
      i++
      continue
    }
    const call = /^(\w+)[\s(]+(.*?)\)?(\s+do\s*\|\w+\|)?$/.exec(trimmed)
    const method = call?.[1]
    const args = call ? codeParts(call[2]!) : []
    // The block of create_table has the columns. The explainer needs only the table.
    const end = call?.[3] ? blockEnd(lines, i) : i
    // With no end of the block, the lines after this one can be a part of the step.
    const sql = method && end < lines.length ? railsSql(method, args) : null
    const last = end === lines.length ? i : end
    const statement = oneLine(lines.slice(i, last + 1).join('\n'))
    if (sql) pieces.push({ type: 'sql', statement, sql })
    else {
      pieces.push({
        type: 'unknown',
        statement,
        why: 'The explainer has no rule for this call of the Rails migration DSL.',
      })
    }
    i = last + 1
  }
  return found ? pieces : [unreadFile(text, NO_UP_STEP)]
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

/**
 * The operations of a migration file, in the order of the file: each item that the file puts in
 * the list `operations`, and each other call of `migrations.X`. A file with no such list also has
 * a record that says it.
 */
function djangoOperations(text: string): Operation[] {
  const out: Operation[] = []
  let known = false
  const add = (name: string, operations: Operation[]): void => {
    // The list has a value that this file does not show.
    if (!known) out.push({ other: name })
    out.push(...operations)
    known = true
  }
  eachName(text, (name, at, end) => {
    const atLineStart = (): boolean =>
      text.slice(text.lastIndexOf('\n', at - 1) + 1, at).trim() === ''
    if (/^(?:from|import)$/.test(name)) return atLineStart() ? expressionEnd(text, end) : end

    const operation = operationName(name)
    const method = /(?:^|\.)operations\.(\w+)$/.exec(name)?.[1]
    if (operation !== undefined || method !== undefined) {
      const found = callOf(text, at, end)
      if (found === 'no call') return end
      if (found === 'no end') {
        // The record has the rest of the file.
        out.push({ other: text.slice(at) })
        known = true
        return text.length
      }
      if (operation !== undefined) {
        out.push({ name: operation, call: found.call, inner: found.inner })
      } else {
        const added = addedOperations(method!, found)
        if (added.length > 0) add(name, added)
      }
      return found.next
    }

    if (!/(?:^|\.)operations$/.test(name)) return end
    // `operations = `, `operations: list = `, `operations += ` and `operations[0:0] = `.
    const slice = /^[ \t]*\[/.exec(text.slice(end))
    const sliceEnd = slice ? closeParen(text, end + slice[0].length - 1) + 1 : 0
    const target = sliceEnd === 0 ? end : sliceEnd
    const assign = (atLineStart() ? /^[ \t]*(?::[^=\n]+)?(\+?)=(?!=)/ : /^[ \t]*(\+?)=(?!=)/).exec(
      text.slice(target),
    )
    if (!assign) return end
    const from = target + assign[0].length
    const stop = expressionEnd(text, from)
    const operations = listedOperations(text.slice(from, stop), known)
    if (assign[1] === '' && sliceEnd === 0) {
      out.push(...operations)
      known = true
    } else add(name, operations)
    return stop
  })
  if (!known) out.push({ other: text.slice(0, 200), why: NO_OPERATIONS })
  return out
}

/** The parts of the operations of a Django migration, in the order of the file. */
function djangoPieces(source: string, dialect: Dialect): Piece[] {
  const text = withoutComments(source, 'python')
  return operationPieces(djangoOperations(text), text, dialect)
}

function operationPieces(operations: Operation[], text: string, dialect: Dialect): Piece[] {
  const pieces: Piece[] = []
  for (const operation of operations) {
    if ('other' in operation) {
      pieces.push({
        type: 'unknown',
        statement: oneLine(operation.other),
        why:
          operation.why ??
          'This is not a call of a Django operation that the explainer knows. It does not run code.',
      })
      continue
    }
    const { name, call, inner } = operation
    const args = codeParts(inner)
    const statement = oneLine(call)
    if (name === 'SeparateDatabaseAndState') {
      // Only the database operations change the database.
      const database =
        pyArg(args, 'database_operations') ?? args.find(arg => !/^\w+\s*=(?!=)/.test(arg))
      if (database && database !== 'None')
        pieces.push(...operationPieces(listedOperations(database), text, dialect))
      continue
    }
    const model = pyString(pyArg(args, 'model_name'))
    const field = pyString(pyArg(args, 'name'))
    if (name === 'RunSQL') {
      const sql = pyArg(args, 'sql') ?? (args[0] && !/^\w+\s*=/.test(args[0]) ? args[0] : undefined)
      pieces.push(
        ...(sql
          ? codeSql(call, sql, dialect)
          : [{ type: 'unknown' as const, statement, why: 'The call has no SQL argument.' }]),
      )
    } else if (name === 'RunPython') {
      const fn = args[0]?.trim()
      if (fn === 'check_ledger' && /\bguard\(/.test(text)) {
        pieces.push({ type: 'draft', statement, draft: dialect => LEDGER_GUARD(dialect) })
      } else if (fn === 'mark_contracted' && /\bcontracted\(/.test(text)) {
        pieces.push({ type: 'draft', statement, draft: LEDGER_UPDATE })
      } else {
        pieces.push({
          type: 'unknown',
          statement,
          why: 'RunPython runs code. The explainer does not read the code.',
        })
      }
    } else if (name === 'AddField' && model && field) {
      const definition = pyArg(args, 'field') ?? ''
      const type = /^models\.(\w+)/.exec(definition)?.[1]
      const open2 = definition.indexOf('(')
      const options =
        open2 === -1 ? [] : codeParts(definition.slice(open2 + 1, closeParen(definition, open2)))
      const nullable = pyArg(options, 'null') === 'True'
      const value = pyArg(options, 'default')
      const dbDefault = pyArg(options, 'db_default')
      if (!type) {
        pieces.push({
          type: 'unknown',
          statement,
          why: 'The explainer cannot read the field of this AddField.',
        })
        continue
      }
      const sql = [
        `ALTER TABLE ${q(model)} ADD COLUMN ${q(field)} ${type}`,
        ...(nullable ? [] : ['NOT NULL']),
        ...(dbDefault !== undefined
          ? [sqlDefault(dbDefault)]
          : value !== undefined
            ? [sqlDefault(value)]
            : []),
      ].join(' ')
      const appDefault = !nullable && value !== undefined && dbDefault === undefined
      pieces.push({
        type: 'sql',
        statement,
        sql,
        adjust: draft => ({
          ...draft,
          ...(appDefault
            ? {
                nMinusOne: {
                  compatible: false,
                  why: 'Django uses `default` to fill the rows, then it removes the default from the database. The old code does not write the column, so each INSERT of the old code fails. Use `db_default` (Django 5.0) or a nullable column.',
                  rule: 'django_default_not_in_database',
                },
              }
            : {}),
          findings: [...(draft.findings ?? []), DJANGO_MODEL_NAME],
        }),
      })
    } else if (name === 'RemoveField' && model && field) {
      pieces.push({
        type: 'sql',
        statement,
        sql: `ALTER TABLE ${q(model)} DROP COLUMN ${q(field)}`,
        adjust: withFinding(DJANGO_MODEL_NAME),
      })
    } else if ((name === 'CreateModel' || name === 'DeleteModel') && field) {
      const table = field.toLowerCase()
      pieces.push({
        type: 'sql',
        statement:
          name === 'CreateModel' ? `migrations.CreateModel(name="${field}", ...)` : statement,
        sql: name === 'CreateModel' ? `CREATE TABLE ${q(table)} ()` : `DROP TABLE ${q(table)}`,
        adjust: withFinding(DJANGO_MODEL_NAME),
      })
    } else {
      pieces.push({
        type: 'unknown',
        statement,
        why: `The explainer has no rule for migrations.${name}. The SQL depends on the state of the models.`,
      })
    }
  }
  return pieces
}

/** The text after the name of an up step that does nothing. */
const EMPTY_STEP = {
  kysely: /^[^{]*\{\s*\}[\s;]*$/,
  alembic: /^[^:]*:(?:\s|\bpass\b|\.\.\.|"""[\s\S]*?""")*$/,
}

/** The start of the receiver of a call at `at`: `meta.tables["a"]` for the call `].drop(`. */
function receiverStart(text: string, at: number): number {
  let start = at
  if (/[)\].]/.test(text[at]!) || text[at - 1] === '.')
    while (start > 0 && /\S/.test(text[start - 1]!)) start--
  return start
}

/** The SQL calls of a Kysely or an Alembic migration that the compiler writes. */
function codePieces(source: string, format: 'kysely' | 'alembic', dialect: Dialect): Piece[] {
  const start =
    format === 'kysely'
      ? /export\s+(?:async\s+)?function\s+up\b|export\s+const\s+up\b/
      : /^def\s+upgrade\b/m
  const stop =
    format === 'kysely'
      ? /export\s+(?:async\s+)?function\s+down\b|export\s+const\s+down\b/
      : /^def\s+downgrade\b/m
  const text = withoutComments(source, format === 'kysely' ? 'typescript' : 'python')
  const from = start.exec(text)
  if (!from) return [unreadFile(text, NO_UP_STEP)]
  const afterStart = text.slice(from.index + from[0].length)
  const to = stop.exec(afterStart)
  // The up step can come after the down step.
  const body = to ? afterStart.slice(0, to.index) : afterStart
  const pieces: Piece[] = []
  const pattern =
    format === 'kysely'
      ? // An executeQuery of `sql` has the SQL in it, so the next match reads it.
        /\bsql\s*\.\s*raw\s*(?:<[^()]*>\s*)?\(|(?:(?:\b\w+|\))\s*)?[?!]?\.\s*executeQuery\s*(?:<[^()]*>\s*)?\((?!\s*sql\s*(?:\.\s*raw\b|[<`]))|\bsql\s*(?:<[^`]*>\s*)?`|(?:\b\w+|\))\s*\.\s*(?:schema|insertInto|updateTable|deleteFrom|mergeInto|replaceInto)\b[^\n]*/g
      : /(?:\bop\.get_bind\s*\(\s*\)|\b\w+|[)\]])[\s\\]*\.\s*(?:exec_driver_sql|execute|drop|drop_all)\s*\(|\bop\.(?!get_bind\b|get_context\b|execute\b)\w+\s*\(/g
  let m: RegExpExecArray | null
  while ((m = pattern.exec(body))) {
    const found = m[0]
    if (found.endsWith('(')) {
      const open = m.index + found.length - 1
      const close = closeParen(body, open)
      if (close === -1) {
        pieces.push({ type: 'unknown', statement: oneLine(found), why: NO_CALL_END })
        break
      }
      const call = body.slice(receiverStart(body, m.index), close + 1)
      pattern.lastIndex = close + 1
      if (/^sql\b|executeQuery[^(]*\($|exec_driver_sql|\.\s*execute\s*\($/.test(found)) {
        pieces.push(...codeSql(call, codeParts(body.slice(open + 1, close))[0] ?? '', dialect))
      } else {
        pieces.push({
          type: 'unknown',
          statement: oneLine(call),
          why: 'The explainer has no rule for this call of the Alembic operations.',
        })
      }
    } else {
      pieces.push({
        type: 'unknown',
        statement: oneLine(found),
        why: 'The explainer reads only the sql.raw calls of a Kysely migration. It does not build the SQL of the query builder.',
      })
    }
  }
  if (pieces.length > 0 || EMPTY_STEP[format].test(body)) return pieces
  return [unreadFile(body, 'The up step has no call that the explainer can read.')]
}

function formatOf(text: string, migrator: ExplainMigrationOptions['migrator']): ExplainFormat {
  if (
    migrator === 'rails' ||
    migrator === 'django' ||
    migrator === 'kysely' ||
    migrator === 'alembic'
  ) {
    return migrator
  }
  if (migrator !== undefined) return 'sql'
  if (/ActiveRecord::Migration/.test(text)) return 'rails'
  if (/\bmigrations\.Migration\b/.test(text)) return 'django'
  if (/^from alembic import|^def upgrade\(/m.test(text)) return 'alembic'
  if (/from ['"]kysely['"]|Kysely</.test(text)) return 'kysely'
  return 'sql'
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
  let format: ExplainFormat
  let pieces: Piece[]
  const findings: ExplainFinding[] = []
  if (typeof input !== 'string') {
    format = 'statements'
    pieces = input.map(sql => ({ type: 'sql', statement: clean(sql), sql }))
  } else {
    format = formatOf(input, options.migrator)
    pieces =
      format === 'rails'
        ? railsPieces(input, dialect)
        : format === 'django'
          ? djangoPieces(input, dialect)
          : format === 'sql'
            ? sqlPieces(input, dialect)
            : codePieces(input, format as 'kysely' | 'alembic', dialect)
    if (format === 'rails' || format === 'django') {
      const migrator: LintMigrator = format
      for (const item of lintMigration(input, migrator).findings) {
        findings.push({
          code: item.code,
          severity: item.allowed ? 'info' : 'error',
          message: item.allowed
            ? `${item.message} A benchdog:allow comment permits it.`
            : item.message,
          source: 'lint',
          rule: item.code,
        })
      }
    }
  }
  const statements = pieces.map(piece => {
    if (piece.type === 'unknown') return finish(piece.statement, unknownDraft(piece.why))
    if (piece.type === 'draft') return finish(piece.statement, piece.draft(dialect))
    const draft = explainSql(piece.sql, dialect, context)
    const mapped = piece.statement === piece.sql || piece.statement === clean(piece.sql)
    return finish(
      piece.statement,
      piece.adjust ? piece.adjust(draft) : draft,
      mapped ? undefined : piece.sql,
    )
  })
  return { dialect, format, statements, findings }
}
