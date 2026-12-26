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
import type { PlanProblem } from './load.js'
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
  if (migrator !== 'rails' && migrator !== 'django' && !sqlMigrator) {
    return {
      ok: false,
      problems: [
        { code: 'unsupported', message: `The compiler does not write ${migrator} migrations yet.` },
      ],
    }
  }
  const hash = planHash(plan)
  const previous = options.previous?.id === plan.id ? options.previous : null
  const warnings: string[] = []
  if (previous && previous.planHash !== hash) {
    warnings.push(
      'The plan changed after the last compile. A migration that is past the planned phase must not change.',
    )
  }
  try {
    const triggers =
      plan.shape === 'cross_store' ? null : syncTriggers(plan, expressions, dialectOf(plan))
    const native = sqlMigrator
      ? sqlFiles(plan, hash, sqlMigrator, options, previous, triggers)
      : migrator === 'rails'
        ? railsFiles(plan, hash, options, previous, triggers)
        : djangoFiles(plan, hash, options, previous, triggers)
    const manifest = buildManifest(plan, expressions, native.host, native.migrations)
    const files: OutputFile[] = [
      ...native.files,
      { path: manifestPath(plan.id), content: `${JSON.stringify(manifest, null, 2)}\n` },
      { path: `benchdog/migrate/${plan.id}.cleanup.md`, content: cleanupChecklist(manifest) },
    ]
    return { ok: true, plan, manifest, files, warnings }
  } catch (error) {
    if (error instanceof ExprError || error instanceof UnsupportedError) {
      return { ok: false, problems: [{ code: error.code, message: error.message }] }
    }
    throw error
  }
}

/** The host settings of a manifest are strings. An empty string is no migration. */
const orNull = (name: string | undefined): string | null => (name ? name : null)

interface NativeFiles {
  files: OutputFile[]
  host: Record<string, string>
  migrations: Manifest['migrations']
}

function railsFiles(
  plan: Plan,
  hash: string,
  options: CompileOptions,
  previous: Manifest | null,
  triggers: TriggerSql | null,
): NativeFiles {
  const rails = {
    railsVersion: options.railsVersion ?? '7.1',
    now: options.now ?? new Date(),
    taken: options.taken ?? [],
  }
  const expand = railsExpandMigration(
    plan,
    hash,
    rails,
    sameRef(previous?.migrations.expand),
    triggers,
  )
  const files: OutputFile[] = [{ path: expand.ref.file, content: expand.content }]
  let contractRef = sameRef(previous?.migrations.contract)
  if (options.contract) {
    const contract = railsContractMigration(
      plan,
      hash,
      { ...rails, taken: [...rails.taken, expand.ref.version] },
      contractRef,
      triggers,
    )
    contractRef = contract.ref
    files.push({ path: contract.ref.file, content: contract.content })
  }
  const host: Record<string, string> = {
    model: options.model ?? previous?.host.model ?? railsModelName(plan.source.table),
    // A plan with two tables also has the model of the target table.
    ...(plan.shape === 'same_table'
      ? {}
      : {
          targetModel:
            options.targetModel ?? previous?.host.targetModel ?? railsModelName(plan.target.table),
        }),
  }
  return { files, host, migrations: { expand: expand.ref, contract: contractRef } }
}

function djangoFiles(
  plan: Plan,
  hash: string,
  options: CompileOptions,
  previous: Manifest | null,
  triggers: TriggerSql | null,
): NativeFiles {
  const derived = djangoModelOf(plan.source.table)
  const app = options.app ?? previous?.host.app ?? derived.app
  // The manifest has the model as `app.Model`.
  const model = (options.model ?? previous?.host.model ?? derived.model).split('.').pop() ?? ''
  const django: DjangoOptions = {
    app,
    appDir: options.appDir ?? previous?.host.appDir ?? app,
    model,
    latest: options.latest === undefined ? '0001_initial' : options.latest,
    taken: options.taken ?? [],
  }
  // The dependency of a migration that is there stays as it is.
  const kept = sameRef(previous?.migrations.expand)
  const expand = djangoExpandMigration(
    plan,
    hash,
    kept ? { ...django, latest: orNull(previous?.host.expandAfter) } : django,
    kept,
    triggers,
  )
  const files: OutputFile[] = [{ path: expand.ref.file, content: expand.content }]
  let contractRef = sameRef(previous?.migrations.contract)
  let contractAfter = previous?.host.contractAfter
  if (options.contract) {
    const after = contractRef ? orNull(contractAfter) : django.latest
    const contract = djangoContractMigration(
      plan,
      hash,
      { ...django, latest: after },
      contractRef,
      expand.ref,
      triggers,
    )
    contractRef = contract.ref
    contractAfter = after ?? ''
    files.push({ path: contract.ref.file, content: contract.content })
  }
  const host: Record<string, string> = {
    app,
    appDir: django.appDir,
    model: `${app}.${model}`,
    expandAfter: kept ? (previous?.host.expandAfter ?? '') : (django.latest ?? ''),
    ...(contractAfter === undefined ? {} : { contractAfter }),
  }
  return { files, host, migrations: { expand: expand.ref, contract: contractRef } }
}

function sqlFiles(
  plan: Plan,
  hash: string,
  migrator: SqlMigrator,
  options: CompileOptions,
  previous: Manifest | null,
  triggers: TriggerSql | null,
): NativeFiles {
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
  const expand = sqlExpandMigration(
    plan,
    hash,
    dialect,
    { ...sql, latest: expandAfter },
    kept,
    triggers,
  )
  const files: OutputFile[] = [{ path: expand.ref.file, content: expand.content }]
  let contractRef = sameRef(previous?.migrations.contract)
  let contractAfter = previous?.host.contractAfter
  if (options.contract) {
    // When the head did not move after the expand migration, or no head is given, the
    // contract comes after the expand migration.
    const moved = sql.latest !== null && sql.latest !== expandAfter
    const head = moved ? sql.latest : expand.ref.version
    const after = contractRef ? orNull(contractAfter) : head
    const contract = sqlContractMigration(
      plan,
      hash,
      dialect,
      { ...sql, latest: after, taken: [...sql.taken, expand.ref.version] },
      contractRef,
      triggers,
    )
    contractRef = contract.ref
    contractAfter = after ?? ''
    files.push({ path: contract.ref.file, content: contract.content })
  }
  const host: Record<string, string> = {
    dir: sql.dir,
    ...(migrator === 'alembic' ? { expandAfter: expandAfter ?? '' } : {}),
    ...(migrator === 'alembic' && contractAfter !== undefined ? { contractAfter } : {}),
  }
  return { files, host, migrations: { expand: expand.ref, contract: contractRef } }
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
  if (options.migrator !== 'rails') {
    const made = sqlLedgerMigration(options.store ?? 'postgres', {
      migrator: options.migrator,
      dir: options.dir ?? SQL_DIRS[options.migrator],
      now: options.now ?? new Date(),
      taken: options.taken ?? [],
      latest: options.latest ?? null,
    })
    return [{ path: made.ref.file, content: made.content }]
  }
  const ledger = railsLedgerMigration({
    railsVersion: options.railsVersion ?? '7.1',
    now: options.now ?? new Date(),
    taken: options.taken ?? [],
  })
  return [{ path: ledger.ref.file, content: ledger.content }]
}
