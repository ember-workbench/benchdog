import type { Plan } from '../types.js'
import { ExprError } from '../expr.js'
import { cleanupChecklist } from './checklist.js'
import {
  djangoContractMigration,
  djangoExpandMigration,
  djangoLedgerFiles,
  djangoModelOf,
} from './django.js'
import type { DjangoOptions } from './django.js'
import {
  SQL_DIRS,
  SQL_MIGRATORS,
  sqlContractMigration,
  sqlExpandMigration,
  sqlLedgerMigration,
} from './sql.js'
import type { SqlMigrator, SqlOptions } from './sql.js'
import { syncTriggers } from './triggers.js'
import type { TriggerSql } from './triggers.js'
import { checkPlan, parsePlanText, planHash } from './load.js'
import type { PlanExpressions, PlanProblem } from './load.js'
import { UnsupportedError, buildManifest, dialectOf } from './manifest.js'
import type { Manifest, MigrationRef } from './manifest.js'
import {
  railsContractMigration,
  railsExpandMigration,
  railsLedgerMigration,
  railsModelName,
} from './rails.js'

export { LEDGER_TABLES } from './ledger.js'
export type { LedgerColumn, LedgerTable } from './ledger.js'
export { checkPlan, parsePlanText, planHash } from './load.js'
export type { PlanExpressions, PlanProblem } from './load.js'
export { UnsupportedError, buildManifest, dialectOf } from './manifest.js'
export type { Manifest, MigrationRef } from './manifest.js'
export { sameTableStatements } from './statements.js'
export { syncTriggers } from './triggers.js'
export {
  SQL_DIRS,
  SQL_MIGRATORS,
  STATEMENT_BREAK,
  contractSql,
  expandSql,
  guardSql,
  ledgerSql,
  sqlType,
} from './sql.js'
export type { SqlMigrator } from './sql.js'
export type { TriggerSql } from './triggers.js'
export type { ParamStyle, Statement } from './statements.js'
export { cleanupChecklist } from './checklist.js'
export { railsModelName, railsVersion } from './rails.js'
export { djangoField, djangoModelOf } from './django.js'
export { WRAPPED_LINTERS, lintMigration } from '../lint.js'
export type {
  LintCode,
  LintFinding,
  LintMigrator,
  MigrationReport,
  WrappedLinter,
} from '../lint.js'
export { explainMigration, explainStatement, splitSql } from '../explain.js'
export type {
  ExplainFact,
  ExplainFinding,
  ExplainFormat,
  ExplainLocks,
  ExplainMigrationOptions,
  ExplainOptions,
  ExplainSource,
  Explanation,
  MigrationExplanation,
  StatementKind,
} from '../explain.js'
export {
  CAST_TYPES,
  ExprError,
  FUNCTIONS,
  exprColumns,
  parseExpr,
  quoteName,
  renderExpr,
} from '../expr.js'
export type { Dialect, Expr } from '../expr.js'

/** A file that the compiler writes, with its path from the root of the app. */
export interface OutputFile {
  path: string
  content: string
}

export interface CompileOptions {
  /** The time of each new migration version. */
  now?: Date
  /** The version of `ActiveRecord::Migration[...]`. The default is `7.1`. */
  railsVersion?: string
  /** The model of the source table. The default comes from the table name. */
  model?: string
  /** Rails, two tables: the model of the target table. The default comes from the table name. */
  targetModel?: string
  /** Django: the label of the app that has the model. The default comes from the table name. */
  app?: string
  /** Django: the directory of the app, from the root of the project. The default is the label. */
  appDir?: string
  /**
   * Django: the name of the last migration of the app, or null when the app has none.
   * Alembic: the revision that is the head, or null.
   */
  latest?: string | null
  /** The SQL migrators: the directory of the migrations, from the root of the app. */
  dir?: string
  /** The manifest of the last compile, so that a migration keeps its version. */
  previous?: Manifest | null
  /** The migration versions that the app has. A new migration does not take one of them. */
  taken?: readonly string[]
  /** Also write the contract migration. Do this only for the cleanup PR. */
  contract?: boolean
}

export type CompileResult =
  | { ok: true; plan: Plan; manifest: Manifest; files: OutputFile[]; warnings: string[] }
  | { ok: false; problems: PlanProblem[] }

/** The path of the manifest of a plan, from the root of the app. */
export const manifestPath = (id: string): string => `benchdog/migrate/${id}.lock.json`

const sameRef = (ref: MigrationRef | null | undefined): MigrationRef | null => ref ?? null

/** What each writer of native files reads. */
interface NativeInput {
  plan: Plan
  hash: string
  options: CompileOptions
  previous: Manifest | null
  triggers: TriggerSql | null
}

interface NativeFiles {
  files: OutputFile[]
  host: Record<string, string>
  migrations: Manifest['migrations']
}

/** The result of one native migration: its reference and its file. */
interface Written {
  ref: MigrationRef
  content: string
}

const fileOf = (written: Written): OutputFile => ({
  path: written.ref.file,
  content: written.content,
})

const unsupported = (migrator: string): CompileResult => ({
  ok: false,
  problems: [
    { code: 'unsupported', message: `The compiler does not write ${migrator} migrations yet.` },
  ],
})

/** The files of the migrator of the plan. */
function nativeFiles(input: NativeInput, migrator: string, sqlMigrator?: SqlMigrator): NativeFiles {
  if (sqlMigrator) return sqlFiles(input, sqlMigrator)
  return migrator === 'rails' ? railsFiles(input) : djangoFiles(input)
}

/** The warnings of a compile: the plan changed after the last compile. */
function compileWarnings(previous: Manifest | null, hash: string): string[] {
  if (!previous || previous.planHash === hash) return []
  return [
    'The plan changed after the last compile. A migration that is past the planned phase must not change.',
  ]
}

/**
 * Compiles a plan: checks it, then writes the manifest, the native migrations and the cleanup
 * checklist. It is deterministic. The same plan and options give the same files.
 */
export function compilePlan(input: string | object, options: CompileOptions = {}): CompileResult {
  const checked = checkPlan(typeof input === 'string' ? parsePlanText(input) : input)
  if (!checked.ok) return checked
  const { plan, expressions } = checked
  const migrator = plan.adapter.migrator
  const sqlMigrator = SQL_MIGRATORS.find(name => name === migrator)
  if (!isNative(migrator, sqlMigrator)) return unsupported(migrator)
  const hash = planHash(plan)
  const previous = options.previous?.id === plan.id ? options.previous : null
  const warnings = compileWarnings(previous, hash)
  try {
    const triggers = triggersOf(plan, expressions)
    const native = nativeFiles({ plan, hash, options, previous, triggers }, migrator, sqlMigrator)
    const manifest = buildManifest(plan, expressions, native.host, native.migrations)
    const files: OutputFile[] = [
      ...native.files,
      { path: manifestPath(plan.id), content: `${JSON.stringify(manifest, null, 2)}\n` },
      { path: `benchdog/migrate/${plan.id}.cleanup.md`, content: cleanupChecklist(manifest) },
    ]
    return { ok: true, plan, manifest, files, warnings }
  } catch (error) {
    if (isCompileError(error)) {
      return { ok: false, problems: [{ code: error.code, message: error.message }] }
    }
    throw error
  }
}

const isNative = (migrator: string, sqlMigrator: SqlMigrator | undefined): boolean =>
  migrator === 'rails' || migrator === 'django' || sqlMigrator !== undefined

const isCompileError = (error: unknown): error is ExprError | UnsupportedError =>
  error instanceof ExprError || error instanceof UnsupportedError

const triggersOf = (plan: Plan, expressions: PlanExpressions): TriggerSql | null =>
  plan.shape === 'cross_store' ? null : syncTriggers(plan, expressions, dialectOf(plan))

/** The host settings of a manifest are strings. An empty string is no migration. */
const orNull = (name: string | undefined): string | null => (name ? name : null)

function railsFiles(input: NativeInput): NativeFiles {
  const { plan, hash, options, previous, triggers } = input
  const rails = {
    railsVersion: options.railsVersion ?? '7.1',
    now: options.now ?? new Date(),
    taken: options.taken ?? [],
  }
  const expand = railsExpandMigration({
    plan,
    hash,
    options: rails,
    previous: sameRef(previous?.migrations.expand),
    triggers,
  })
  const files: OutputFile[] = [fileOf(expand)]
  let contractRef = sameRef(previous?.migrations.contract)
  if (options.contract) {
    const contract = railsContractMigration({
      plan,
      hash,
      options: rails,
      previous: contractRef,
      triggers,
    })
    contractRef = contract.ref
    files.push(fileOf(contract))
  }
  return {
    files,
    host: railsHost(input),
    migrations: { expand: expand.ref, contract: contractRef },
  }
}

function railsHost(input: NativeInput): Record<string, string> {
  const { plan, options, previous } = input
  return {
    model: options.model ?? previous?.host.model ?? railsModelName(plan.source.table),
    // A plan with two tables also has the model of the target table.
    ...(plan.shape === 'same_table'
      ? {}
      : {
          targetModel:
            options.targetModel ?? previous?.host.targetModel ?? railsModelName(plan.target.table),
        }),
  }
}

/** The Django options of a compile: the app, its directory, the model and the head. */
function djangoOptions(input: NativeInput): DjangoOptions {
  const { plan, options, previous } = input
  const derived = djangoModelOf(plan.source.table)
  const app = options.app ?? previous?.host.app ?? derived.app
  // The manifest has the model as `app.Model`.
  const model = (options.model ?? previous?.host.model ?? derived.model).split('.').pop() ?? ''
  return {
    app,
    appDir: options.appDir ?? previous?.host.appDir ?? app,
    model,
    latest: options.latest === undefined ? '0001_initial' : options.latest,
    taken: options.taken ?? [],
  }
}

function djangoFiles(input: NativeInput): NativeFiles {
  const { plan, hash, options, previous, triggers } = input
  const django = djangoOptions(input)
  // The dependency of a migration that is there stays as it is.
  const kept = sameRef(previous?.migrations.expand)
  const expand = djangoExpandMigration({
    plan,
    hash,
    options: kept ? { ...django, latest: orNull(previous?.host.expandAfter) } : django,
    previous: kept,
    triggers,
  })
  const files: OutputFile[] = [fileOf(expand)]
  let contractRef = sameRef(previous?.migrations.contract)
  let contractAfter = previous?.host.contractAfter
  if (options.contract) {
    const after = contractRef ? orNull(contractAfter) : django.latest
    const contract = djangoContractMigration({
      plan,
      hash,
      options: { ...django, latest: after },
      previous: contractRef,
      expand: expand.ref,
      triggers,
    })
    contractRef = contract.ref
    contractAfter = after ?? ''
    files.push(fileOf(contract))
  }
  const host: Record<string, string> = {
    app: django.app,
    appDir: django.appDir,
    model: `${django.app}.${django.model}`,
    expandAfter: kept ? (previous?.host.expandAfter ?? '') : (django.latest ?? ''),
    ...(contractAfter === undefined ? {} : { contractAfter }),
  }
  return { files, host, migrations: { expand: expand.ref, contract: contractRef } }
}

function sqlFiles(input: NativeInput, migrator: SqlMigrator): NativeFiles {
  const { plan, hash, options, previous, triggers } = input
  const dialect = dialectOf(plan)
  const sql: SqlOptions = {
    migrator,
    dir: options.dir ?? previous?.host.dir ?? SQL_DIRS[migrator],
    now: options.now ?? new Date(),
    taken: options.taken ?? [],
    latest: options.latest ?? null,
  }
  // The parent revision of a migration that is there stays as it is. Only Alembic uses it.
  const kept = sameRef(previous?.migrations.expand)
  const expandAfter = kept ? orNull(previous?.host.expandAfter) : sql.latest
  const expand = sqlExpandMigration({
    plan,
    hash,
    dialect,
    options: { ...sql, latest: expandAfter },
    previous: kept,
    triggers,
  })
  const files: OutputFile[] = [fileOf(expand)]
  let contractRef = sameRef(previous?.migrations.contract)
  let contractAfter = previous?.host.contractAfter
  if (options.contract) {
    const after = contractRef ? orNull(contractAfter) : sqlHead(sql, expandAfter, expand.ref)
    const contract = sqlContractMigration({
      plan,
      hash,
      dialect,
      options: { ...sql, latest: after },
      previous: contractRef,
      triggers,
    })
    contractRef = contract.ref
    contractAfter = after ?? ''
    files.push(fileOf(contract))
  }
  const host = sqlHost(sql, { expandAfter, contractAfter })
  return { files, host, migrations: { expand: expand.ref, contract: contractRef } }
}

/**
 * The parent of the contract migration. When the head did not move after the expand migration,
 * or no head is given, the contract comes after the expand migration.
 */
function sqlHead(sql: SqlOptions, expandAfter: string | null, expand: MigrationRef): string | null {
  const moved = sql.latest !== null && sql.latest !== expandAfter
  return moved ? sql.latest : expand.version
}

/** The host settings of a SQL migrator. Only Alembic keeps the parent revisions. */
function sqlHost(
  sql: SqlOptions,
  after: { expandAfter: string | null; contractAfter: string | undefined },
): Record<string, string> {
  if (sql.migrator !== 'alembic') return { dir: sql.dir }
  return {
    dir: sql.dir,
    expandAfter: after.expandAfter ?? '',
    ...(after.contractAfter === undefined ? {} : { contractAfter: after.contractAfter }),
  }
}

export interface InitOptions {
  migrator: 'rails' | 'django' | SqlMigrator
  /** The SQL migrators: the store of the app. The default is `postgres`. */
  store?: 'postgres' | 'mysql' | 'sqlite'
  /** The SQL migrators: the directory of the migrations. */
  dir?: string
  /** Alembic: the revision that is the head, or null. */
  latest?: string | null
  now?: Date
  railsVersion?: string
  taken?: readonly string[]
}

/**
 * The files of `benchdog migrate init`. For Rails it is the migration that makes the ledger
 * tables. For Django it is the ledger app of the `benchdog-migrate` Python package: an app
 * does not copy these files, it adds `benchdog_migrate.django` to `INSTALLED_APPS`.
 */
export function initFiles(options: InitOptions): OutputFile[] {
  if (options.migrator === 'django') return djangoLedgerFiles()
  const made =
    options.migrator === 'rails' ? railsLedger(options) : sqlLedger(options, options.migrator)
  return [fileOf(made)]
}

function railsLedger(options: InitOptions): Written {
  return railsLedgerMigration({
    railsVersion: options.railsVersion ?? '7.1',
    now: options.now ?? new Date(),
    taken: options.taken ?? [],
  })
}

function sqlLedger(options: InitOptions, migrator: SqlMigrator): Written {
  return sqlLedgerMigration(options.store ?? 'postgres', {
    migrator,
    dir: options.dir ?? SQL_DIRS[migrator],
    now: options.now ?? new Date(),
    taken: options.taken ?? [],
    latest: options.latest ?? null,
  })
}
