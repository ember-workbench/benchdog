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
import { checkPlan, parsePlanText, planHash } from './load.js'
import type { PlanProblem } from './load.js'
import { UnsupportedError, buildManifest, dialectOf } from './manifest.js'
import type { Manifest, MigrationRef, MigrationSource, WrittenMigration } from './manifest.js'
import {
  railsContractMigration,
  railsExpandMigration,
  railsLedgerMigration,
  railsModelName,
} from './rails.js'
import type { RailsOptions } from './rails.js'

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

/** What the writer of each migrator needs for one compile. */
interface Build extends MigrationSource {
  options: CompileOptions
  /** The manifest of the last compile of this plan, or null. */
  previous: Manifest | null
}

interface NativeFiles {
  files: OutputFile[]
  host: Record<string, string>
  migrations: Manifest['migrations']
}

/** The writer of each migrator that the compiler has. */
const WRITERS: Partial<Record<Plan['adapter']['migrator'], (build: Build) => NativeFiles>> = {
  rails: railsFiles,
  django: djangoFiles,
  ...Object.fromEntries(
    SQL_MIGRATORS.map(migrator => [migrator, (build: Build) => sqlFiles(build, migrator)]),
  ),
}

const unsupported = (message: string): CompileResult => ({
  ok: false,
  problems: [{ code: 'unsupported', message }],
})

const planWarnings = (previous: Manifest | null, hash: string): string[] =>
  previous && previous.planHash !== hash
    ? [
        'The plan changed after the last compile. A migration that is past the planned phase must not change.',
      ]
    : []

/** The result of `compile`, or the problem of a plan that it refuses. */
function refusals(compile: () => CompileResult): CompileResult {
  try {
    return compile()
  } catch (error) {
    if (error instanceof ExprError || error instanceof UnsupportedError) {
      return { ok: false, problems: [{ code: error.code, message: error.message }] }
    }
    throw error
  }
}

/**
 * Compiles a plan: checks it, then writes the manifest, the native migrations and the cleanup
 * checklist. It is deterministic. The same plan and options give the same files.
 */
export function compilePlan(input: string | object, options: CompileOptions = {}): CompileResult {
  const checked = checkPlan(typeof input === 'string' ? parsePlanText(input) : input)
  if (!checked.ok) return checked
  const { plan, expressions } = checked
  const { migrator } = plan.adapter
  const write = WRITERS[migrator]
  if (!write) return unsupported(`The compiler does not write ${migrator} migrations yet.`)
  const hash = planHash(plan)
  const previous = options.previous?.id === plan.id ? options.previous : null
  return refusals(() => {
    const triggers =
      plan.shape === 'cross_store' ? null : syncTriggers(plan, expressions, dialectOf(plan))
    const native = write({ plan, hash, triggers, options, previous })
    const manifest = buildManifest(plan, expressions, native.host, native.migrations)
    const files: OutputFile[] = [
      ...native.files,
      { path: manifestPath(plan.id), content: `${JSON.stringify(manifest, null, 2)}\n` },
      { path: `benchdog/migrate/${plan.id}.cleanup.md`, content: cleanupChecklist(manifest) },
    ]
    return { ok: true, plan, manifest, files, warnings: planWarnings(previous, hash) }
  })
}

/** The host settings of a manifest are strings. An empty string is no migration. */
const orNull = (name: string | undefined): string | null => (name ? name : null)

const fileOf = ({ ref, content }: WrittenMigration): OutputFile => ({ path: ref.file, content })

/** The contract step of a compile. `after` is the migration before it, for the host settings. */
interface Contract {
  files: OutputFile[]
  ref: MigrationRef | null
  after: string | undefined
}

/** The contract step of the last compile. A compile with no contract option keeps it. */
const keptContract = (previous: Manifest | null): Contract => ({
  files: [],
  ref: previous?.migrations.contract ?? null,
  after: previous?.host.contractAfter,
})

const keptExpand = (previous: Manifest | null): MigrationRef | null =>
  previous?.migrations.expand ?? null

const railsOptions = (
  options: Pick<CompileOptions, 'railsVersion' | 'now' | 'taken'>,
): Required<RailsOptions> => ({
  railsVersion: options.railsVersion ?? '7.1',
  now: options.now ?? new Date(),
  taken: options.taken ?? [],
})

function railsHost({ plan, options, previous }: Build): Record<string, string> {
  const model = options.model ?? previous?.host.model ?? railsModelName(plan.source.table)
  if (plan.shape === 'same_table') return { model }
  // A plan with two tables also has the model of the target table.
  const targetModel =
    options.targetModel ?? previous?.host.targetModel ?? railsModelName(plan.target.table)
  return { model, targetModel }
}

function railsContract(build: Build, rails: RailsOptions): Contract {
  const kept = keptContract(build.previous)
  if (!build.options.contract) return kept
  const contract = railsContractMigration(build, rails, kept.ref)
  return { ...kept, files: [fileOf(contract)], ref: contract.ref }
}

function railsFiles(build: Build): NativeFiles {
  const rails = railsOptions(build.options)
  const expand = railsExpandMigration(build, rails, keptExpand(build.previous))
  const contract = railsContract(build, {
    ...rails,
    taken: [...rails.taken, expand.ref.version],
  })
  return {
    files: [fileOf(expand), ...contract.files],
    host: railsHost(build),
    migrations: { expand: expand.ref, contract: contract.ref },
  }
}

/** The name of the model. The manifest has it as `app.Model`. */
function djangoModel({ plan, options, previous }: Build): string {
  const name = options.model ?? previous?.host.model ?? djangoModelOf(plan.source.table).model
  return name.split('.').pop() ?? ''
}

function djangoOptions(build: Build): DjangoOptions {
  const { options, previous } = build
  const app = options.app ?? previous?.host.app ?? djangoModelOf(build.plan.source.table).app
  return {
    app,
    appDir: options.appDir ?? previous?.host.appDir ?? app,
    model: djangoModel(build),
    latest: options.latest === undefined ? '0001_initial' : options.latest,
    taken: options.taken ?? [],
  }
}

function djangoContract(build: Build, django: DjangoOptions, expand: MigrationRef): Contract {
  const kept = keptContract(build.previous)
  if (!build.options.contract) return kept
  const after = kept.ref ? orNull(kept.after) : django.latest
  const contract = djangoContractMigration(build, { ...django, latest: after }, kept.ref, expand)
  return { files: [fileOf(contract)], ref: contract.ref, after: after ?? '' }
}

function djangoFiles(build: Build): NativeFiles {
  const django = djangoOptions(build)
  // The dependency of a migration that is there stays as it is.
  const kept = keptExpand(build.previous)
  const latest = kept ? orNull(build.previous?.host.expandAfter) : django.latest
  const expand = djangoExpandMigration(build, { ...django, latest }, kept)
  const contract = djangoContract(build, django, expand.ref)
  return {
    files: [fileOf(expand), ...contract.files],
    host: {
      app: django.app,
      appDir: django.appDir,
      model: `${django.app}.${django.model}`,
      expandAfter: latest ?? '',
      ...(contract.after === undefined ? {} : { contractAfter: contract.after }),
    },
    migrations: { expand: expand.ref, contract: contract.ref },
  }
}

const sqlOptions = (
  migrator: SqlMigrator,
  options: Pick<CompileOptions, 'dir' | 'now' | 'taken' | 'latest'>,
  previous: Manifest | null = null,
): SqlOptions => ({
  migrator,
  dir: options.dir ?? previous?.host.dir ?? SQL_DIRS[migrator],
  now: options.now ?? new Date(),
  taken: options.taken ?? [],
  latest: options.latest ?? null,
})

/** The contract step of a SQL migrator. `expandAfter` is the migration before the expand. */
function sqlContract(
  build: Build,
  sql: SqlOptions,
  expand: MigrationRef,
  expandAfter: string | null,
): Contract {
  const kept = keptContract(build.previous)
  if (!build.options.contract) return kept
  // When the head did not move after the expand migration, or no head is given, the
  // contract comes after the expand migration.
  const moved = sql.latest !== null && sql.latest !== expandAfter
  const head = moved ? sql.latest : expand.version
  const after = kept.ref ? orNull(kept.after) : head
  const options = { ...sql, latest: after, taken: [...sql.taken, expand.version] }
  const contract = sqlContractMigration(build, dialectOf(build.plan), options, kept.ref)
  return { files: [fileOf(contract)], ref: contract.ref, after: after ?? '' }
}

/** The host settings of a SQL migrator. Only Alembic has the parent of each migration. */
function sqlHost(
  { dir, migrator }: SqlOptions,
  expandAfter: string | null,
  contractAfter: string | undefined,
): Record<string, string> {
  if (migrator !== 'alembic') return { dir }
  return {
    dir,
    expandAfter: expandAfter ?? '',
    ...(contractAfter === undefined ? {} : { contractAfter }),
  }
}

function sqlFiles(build: Build, migrator: SqlMigrator): NativeFiles {
  const { plan, options, previous } = build
  const sql = sqlOptions(migrator, options, previous)
  // The parent revision of a migration that is there stays as it is. Only Alembic uses it.
  const kept = keptExpand(previous)
  const latest = kept ? orNull(previous?.host.expandAfter) : sql.latest
  const expand = sqlExpandMigration(build, dialectOf(plan), { ...sql, latest }, kept)
  const contract = sqlContract(build, sql, expand.ref, latest)
  return {
    files: [fileOf(expand), ...contract.files],
    host: sqlHost(sql, latest, contract.after),
    migrations: { expand: expand.ref, contract: contract.ref },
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
  const { migrator } = options
  if (migrator === 'django') return djangoLedgerFiles()
  const ledger =
    migrator === 'rails'
      ? railsLedgerMigration(railsOptions(options))
      : sqlLedgerMigration(options.store ?? 'postgres', sqlOptions(migrator, options))
  return [fileOf(ledger)]
}
