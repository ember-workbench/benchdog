/**
 * The rules of `benchdog migrate lint` for the migration files of an app. They are static:
 * they read the text of a file. The wrapped linters (strong_migrations, Squawk and
 * django-migration-linter) check the safety of each schema operation.
 */

import { sqlStrings } from './code-text.js'

export type LintMigrator = 'rails' | 'django'

export type LintCode = 'data_in_chain' | 'mixed_ddl_data' | 'destructive_pre_deploy'

export interface LintFinding {
  code: LintCode
  message: string
  /** True when a `benchdog:allow` comment of the file names the code. */
  allowed: boolean
}

export interface MigrationReport {
  /** `pre` runs before the deploy of the code. `post` runs after it. */
  phase: 'pre' | 'post'
  /** True when Benchdog wrote the file from a plan. */
  generated: boolean
  schema: string[]
  data: string[]
  destructive: string[]
  findings: LintFinding[]
}

const RAILS_SCHEMA =
  /\b(create_table|drop_table|create_join_table|drop_join_table|change_table|rename_table|add_column|add_columns|remove_column|remove_columns|rename_column|change_column|change_column_null|change_column_default|add_index|remove_index|rename_index|add_reference|remove_reference|add_belongs_to|remove_belongs_to|add_foreign_key|remove_foreign_key|validate_foreign_key|add_check_constraint|remove_check_constraint|validate_check_constraint|add_timestamps|remove_timestamps|enable_extension|create_enum)\b/g
const RAILS_DATA =
  /\.(update_all|delete_all|destroy_all|find_each|find_in_batches|in_batches|insert_all!?|upsert_all|update_columns?|save!?|update!|destroy!?)(?![\w?])/g
const RAILS_DESTRUCTIVE =
  /\b(drop_table|drop_join_table|rename_table|remove_column|remove_columns|rename_column|change_column|remove_reference|remove_belongs_to)\b/g

const DJANGO_SCHEMA =
  /\bmigrations\.(CreateModel|DeleteModel|RenameModel|AlterModelTable|AddField|RemoveField|AlterField|RenameField|AddIndex|RemoveIndex|RenameIndex|AddConstraint|RemoveConstraint|AlterUniqueTogether|AlterIndexTogether)\b/g
const DJANGO_DATA = /\bmigrations\.(RunPython)\s*\(/g
const DJANGO_DESTRUCTIVE =
  /\bmigrations\.(DeleteModel|RenameModel|AlterModelTable|RemoveField|RenameField)\b/g

type Patterns = Record<'schema' | 'data' | 'destructive', RegExp>

const CALLS: Record<LintMigrator, Patterns> = {
  rails: { schema: RAILS_SCHEMA, data: RAILS_DATA, destructive: RAILS_DESTRUCTIVE },
  django: { schema: DJANGO_SCHEMA, data: DJANGO_DATA, destructive: DJANGO_DESTRUCTIVE },
}

const SQL_DATA = /\b(UPDATE\s+[\w."`]+\s+SET|INSERT\s+INTO|DELETE\s+FROM)\b/g
const SQL_SCHEMA = /\b(ALTER\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX|CREATE\s+TABLE)\b/g
const SQL_DESTRUCTIVE = /\b(DROP\s+TABLE|DROP\s+COLUMN|RENAME\s+(?:COLUMN|TO))\b/g
/** A string or a comment of SQL. It can have English text in it. */
const SQL_TEXT = /'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g

const POST_MARK = /\(post-deploy\)|benchdog:phase\s+post\b/
const GENERATED_MARK = /Benchdog wrote this file/
const ALLOW_MARK = /benchdog:allow\s+([a-z_,\s]+)/g

/** The names that a pattern finds in the text, one time each, in the order of the text. */
const names = (text: string, pattern: RegExp): string[] => {
  const found = new Set<string>()
  for (const match of text.matchAll(pattern)) {
    found.add((match[1] ?? match[0]).replace(/\s+/g, ' '))
  }
  return [...found]
}

/**
 * The names of a SQL pattern. In uppercase, it is SQL in each place of the file. In lowercase, it
 * can be English text ("drop column a later"), so it counts only in a string that is SQL.
 */
function sqlNames(code: string, sql: string, pattern: RegExp): string[] {
  const found = names(code, pattern)
  const more = names(sql, new RegExp(pattern.source, 'gi'))
  return [...found, ...more.filter(name => !found.includes(name))]
}

/** The comment lines of a file, and the file with no comment lines. */
function split(text: string): { comments: string; code: string } {
  const comments: string[] = []
  const code: string[] = []
  for (const line of text.split('\n')) {
    const at = line.search(/(^|\s)#/)
    if (at === -1) code.push(line)
    else {
      comments.push(line.slice(at))
      // A `#` in a string stays in the code. A comment line has only the comment.
      code.push(/^\s*#/.test(line) ? '' : line)
    }
  }
  return { comments: comments.join('\n'), code: code.join('\n') }
}

const MESSAGES: Record<LintCode, (report: MigrationReport) => string> = {
  data_in_chain: report =>
    `The migration changes data (${report.data.join(', ')}). Data changes do not go in the migration chain. Use a Benchdog plan or a backfill job.`,
  mixed_ddl_data: report =>
    `The migration changes the schema (${report.schema.join(', ')}) and the data (${report.data.join(', ')}). Put them in different steps.`,
  destructive_pre_deploy: report =>
    `The migration removes or renames (${report.destructive.join(', ')}), and it is not a post-deploy migration. Old code that is live can break. Add the comment "benchdog:phase post".`,
}

/** What a migration file does, with no findings. */
function readMigration(comments: string, code: string, migrator: LintMigrator): MigrationReport {
  const sql = sqlStrings(code, migrator === 'rails' ? 'ruby' : 'python')
    .map(text => text.replace(SQL_TEXT, "''"))
    .join('\n')
  const { schema, data, destructive } = CALLS[migrator]
  return {
    phase: POST_MARK.test(comments) ? 'post' : 'pre',
    generated: GENERATED_MARK.test(comments),
    schema: [...names(code, schema), ...sqlNames(code, sql, SQL_SCHEMA)],
    data: [...names(code, data), ...sqlNames(code, sql, SQL_DATA)],
    destructive: [...names(code, destructive), ...sqlNames(code, sql, SQL_DESTRUCTIVE)],
    findings: [],
  }
}

/** The rules that the migration breaks. */
function brokenRules(report: MigrationReport): LintCode[] {
  const { generated, phase, schema, data, destructive } = report
  const codes: LintCode[] = []
  if (!generated && data.length > 0) {
    codes.push(schema.length + destructive.length > 0 ? 'mixed_ddl_data' : 'data_in_chain')
  }
  if (destructive.length > 0 && phase === 'pre') codes.push('destructive_pre_deploy')
  return codes
}

/**
 * Checks one migration file. A comment `benchdog:allow <code>` in the file permits a finding.
 * A file that Benchdog wrote passes the data rules: its guard is not a data change.
 */
export function lintMigration(text: string, migrator: LintMigrator): MigrationReport {
  const { comments, code } = split(text)
  const report = readMigration(comments, code, migrator)
  const allowed = new Set(
    [...comments.matchAll(ALLOW_MARK)].flatMap(match => (match[1] ?? '').split(/[\s,]+/)),
  )
  const findings = brokenRules(report).map(code => ({
    code,
    message: MESSAGES[code](report),
    allowed: allowed.has(code),
  }))
  return { ...report, findings }
}

export interface WrappedLinter {
  name: 'strong_migrations' | 'django-migration-linter' | 'squawk'
  /** The files of the app that show that the linter is there. */
  evidence: RegExp
  install: string
}

/** The linters that Benchdog wraps, for each migrator. It does not write their rules again. */
export const WRAPPED_LINTERS: Record<LintMigrator, WrappedLinter[]> = {
  rails: [
    {
      name: 'strong_migrations',
      evidence: /^ {4}strong_migrations \(/m,
      install: 'Add `gem "strong_migrations"` to the Gemfile.',
    },
  ],
  django: [
    {
      name: 'django-migration-linter',
      evidence: /django[-_]migration[-_]linter/i,
      install:
        'Add `django-migration-linter` to the dependencies, and `django_migration_linter` to INSTALLED_APPS.',
    },
  ],
}
