import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { migrateCompile, migrateLint } from '@benchdog-ts/cli'
import type { Plan } from '@benchdog-ts/migrate'
import {
  checkPlan,
  compilePlan,
  contractSql,
  dialectOf,
  expandSql,
  explainMigration,
  parsePlanText,
  planHash,
} from '@benchdog-ts/migrate/compiler'
import type {
  Dialect,
  ExplainMigrationOptions,
  Manifest,
  MigrationExplanation,
  PlanProblem,
} from '@benchdog-ts/migrate/compiler'

import { inspectSchema, tableStatistics } from './catalog.js'
import type { SchemaInfo, TableInfo, TableStatistics } from './catalog.js'
import { ToolError, dialectOfUrl, openConn } from './db.js'
import type { Conn } from './db.js'

/** The settings of the server. They come from the environment. */
export interface Config {
  /** `BENCHDOG_MIGRATE_DATABASE_URL`: the database of the app. The server only reads it. */
  databaseUrl?: string
  /** `BENCHDOG_MIGRATE_SHADOW_URL`: a throwaway database. Only `shadow_apply` writes to it. */
  shadowUrl?: string
}

export function configFromEnv(env: Record<string, string | undefined> = process.env): Config {
  return {
    ...(env.BENCHDOG_MIGRATE_DATABASE_URL
      ? { databaseUrl: env.BENCHDOG_MIGRATE_DATABASE_URL }
      : {}),
    ...(env.BENCHDOG_MIGRATE_SHADOW_URL ? { shadowUrl: env.BENCHDOG_MIGRATE_SHADOW_URL } : {}),
  }
}

/** Runs `fn` on a read-only session of the database of the app. */
export async function withMain<T>(config: Config, fn: (conn: Conn) => Promise<T>): Promise<T> {
  if (!config.databaseUrl) {
    throw new ToolError(
      'no_database',
      'BENCHDOG_MIGRATE_DATABASE_URL is not set. The tool needs the database of the app.',
    )
  }
  const conn = await openConn(config.databaseUrl, { readOnly: true })
  try {
    return await fn(conn)
  } finally {
    await conn.close()
  }
}

/** `inspect_schema`: the tables of the database of the app, from the catalog. */
export function inspectSchemaTool(
  config: Config,
  args: { tables?: string[] },
): Promise<SchemaInfo> {
  return withMain(config, conn => inspectSchema(conn, args.tables))
}

/** `statistics`: the planner statistics of one table. The result has no value of a row. */
export function statisticsTool(config: Config, args: { table: string }): Promise<TableStatistics> {
  return withMain(config, conn => tableStatistics(conn, args.table))
}

export interface LintResult {
  ok: boolean
  findings: { file: string; code: string; message: string }[]
  warnings: { level: 'warning' | 'error'; code: string; message: string }[]
  summary: string
}

/**
 * `lint`: the rules of `benchdog migrate lint` for the migration files of an app. It runs the
 * function of `@benchdog-ts/cli`, so the result is the same as the command.
 */
export async function lintTool(args: {
  dir: string
  base?: string
  migrator?: string
}): Promise<LintResult> {
  const result = await migrateLint({
    dir: resolve(args.dir),
    ...(args.base ? { base: args.base } : {}),
    ...(args.migrator ? { migrator: args.migrator } : {}),
  })
  if (result.code === 2) throw new ToolError('lint_failed', result.output.trim())
  const lines = result.output.split('\n').filter(line => line !== '')
  const findings: LintResult['findings'] = []
  const warnings: LintResult['warnings'] = []
  for (const line of lines.slice(0, -1)) {
    const level = /^(warning|error): (\w+): (.*)$/.exec(line)
    const found = /^(.+?): (\w+): (.*)$/.exec(line)
    if (level) {
      warnings.push({ level: level[1] as 'warning' | 'error', code: level[2]!, message: level[3]! })
    } else if (found) findings.push({ file: found[1]!, code: found[2]!, message: found[3]! })
    else if (warnings.length > 0) warnings[warnings.length - 1]!.message += `\n${line}`
  }
  return { ok: result.code === 0, findings, warnings, summary: lines.at(-1) ?? '' }
}

/** A copy of the plan for the `sql` migrator: its statements are plain SQL. */
function asSql(plan: Plan): Plan {
  return { ...plan, adapter: { ...plan.adapter, migrator: 'sql' } }
}

export type Compiled =
  | {
      ok: true
      /** The plan as the caller wrote it, and its hash. */
      plan: Plan
      planHash: string
      /** The manifest of the copy of the plan for the `sql` migrator. */
      manifest: Manifest
      dialect: Dialect
      up: string[]
      down: string[]
      contract: string[]
    }
  | { ok: false; problems: PlanProblem[] }

/**
 * Compiles a plan for the `sql` migrator, with any migrator in the plan: the statements of
 * the expand step and of the contract step are then plain SQL.
 */
export function compileAsSql(input: string | object): Compiled {
  let value: unknown
  try {
    value = typeof input === 'string' ? parsePlanText(input) : input
  } catch (error) {
    return { ok: false, problems: [{ code: 'yaml', message: (error as Error).message }] }
  }
  const checked = checkPlan(value)
  if (!checked.ok) return checked
  const compiled = compilePlan(asSql(checked.plan), { now: new Date(0), contract: true })
  if (!compiled.ok) return compiled
  try {
    const dialect = dialectOf(compiled.plan)
    const { manifest } = compiled
    const { up, down } = expandSql(compiled.plan, dialect, manifest.triggers)
    const hash = planHash(checked.plan)
    const contract = contractSql(compiled.plan, hash, dialect, manifest.triggers)
    return { ok: true, plan: checked.plan, planHash: hash, manifest, dialect, up, down, contract }
  } catch (error) {
    return { ok: false, problems: [{ code: 'unsupported', message: (error as Error).message }] }
  }
}

export type ExplainResult =
  | { ok: true; from: 'sql' | 'file'; explanation: MigrationExplanation }
  | {
      ok: true
      from: 'plan'
      planId: string
      note: string
      expand: MigrationExplanation
      contract: MigrationExplanation
    }
  | { ok: false; problems: PlanProblem[] }

const DIALECTS: readonly Dialect[] = ['postgres', 'mysql', 'sqlite']

/**
 * `explain`: the explanation records of SQL text, of a migration file or of a plan. For a
 * plan it compiles the plan and explains the statements of the expand and the contract steps.
 */
export async function explainTool(
  config: Config,
  args: { plan?: string; file?: string; sql?: string; dialect?: string; migrator?: string },
): Promise<ExplainResult> {
  const given = [args.plan, args.file, args.sql].filter(value => value !== undefined)
  if (given.length !== 1) {
    throw new ToolError('bad_arguments', 'Give one of plan, file or sql.')
  }
  if (args.plan !== undefined) {
    const compiled = compileAsSql(args.plan)
    if (!compiled.ok) return compiled
    const { dialect } = compiled
    return {
      ok: true,
      from: 'plan',
      planId: compiled.plan.id,
      note: 'The records are for the SQL statements of the plan. A migrator with a DSL (Rails, Django) runs the same schema changes.',
      expand: explainMigration(compiled.up, { dialect }),
      contract: explainMigration(compiled.contract, { dialect }),
    }
  }
  const dialect =
    DIALECTS.find(name => name === args.dialect) ??
    (config.databaseUrl ? dialectOfUrl(config.databaseUrl) : 'postgres')
  if (args.dialect !== undefined && dialect !== args.dialect) {
    throw new ToolError('bad_arguments', 'The dialect must be postgres, mysql or sqlite.')
  }
  const migrator = args.migrator as ExplainMigrationOptions['migrator']
  if (args.sql !== undefined) {
    return {
      ok: true,
      from: 'sql',
      explanation: explainMigration(args.sql, { dialect, migrator: 'sql' }),
    }
  }
  const text = await readFile(resolve(args.file!), 'utf8')
  return {
    ok: true,
    from: 'file',
    explanation: explainMigration(text, { dialect, ...(migrator ? { migrator } : {}) }),
  }
}

const SQL_STORES = new Set(['postgres', 'mysql', 'sqlite'])

/**
 * The problems of a plan against the schema of the database: the source table, its columns
 * and its key are there, and the target is not there yet (or, for `move_field`, the target
 * table is there).
 */
export function checkAgainstSchema(plan: Plan, schema: SchemaInfo): PlanProblem[] {
  const problems: PlanProblem[] = []
  const add: AddProblem = (code, message) => void problems.push({ code, message })
  const table = (name: string) => schema.tables.find(item => item.name === name)
  const key = plan.source.key ?? 'id'
  const source = table(plan.source.table)
  if (sourceIsInSql(plan)) checkSource(plan, source, key, add)
  const target = table(plan.target.table)
  const targetColumns = new Set(target?.columns.map(column => column.name) ?? [])
  if (plan.shape === 'same_table' && source) checkNewColumns(plan, targetColumns, add)
  if (plan.shape === 'move_field') checkMoveTarget({ plan, target, targetColumns, key, add })
  if ((plan.shape === 'table_rewrite' || plan.shape === 'cross_store') && target) {
    add(
      'target_table_exists',
      `The target table ${plan.target.table} is in the database. The expand step makes it.`,
    )
  }
  return problems
}

/** The source of a cross-store plan is not in this database. */
function sourceIsInSql(plan: Plan): boolean {
  return SQL_STORES.has(plan.source.store ?? plan.adapter.store) && plan.shape !== 'cross_store'
}

type AddProblem = (code: string, message: string) => void

/** The source table, its columns and its key are in the database. */
function checkSource(
  plan: Plan,
  source: TableInfo | undefined,
  key: string,
  add: AddProblem,
): void {
  if (!source) {
    add('source_table_missing', `The source table ${plan.source.table} is not in the database.`)
    return
  }
  const names = new Set(source.columns.map(column => column.name))
  for (const column of plan.source.columns) {
    if (!names.has(column)) {
      add(
        'source_column_missing',
        `The source column ${plan.source.table}.${column} is not in the database.`,
      )
    }
  }
  if (!names.has(key)) {
    add(
      'key_missing',
      `The key ${plan.source.table}.${key} is not in the database. Set source.key.`,
    )
  } else if (!isUniqueKey(source, key)) {
    add(
      'key_not_unique',
      `The key ${plan.source.table}.${key} has no primary key and no unique index.`,
    )
  }
}

/** The key is the whole primary key, or the only column of a unique index. */
function isUniqueKey(source: TableInfo, key: string): boolean {
  return (
    (source.primaryKey.length === 1 && source.primaryKey[0] === key) ||
    source.indexes.some(
      index => index.unique && index.columns.length === 1 && index.columns[0] === key,
    )
  )
}

/** A new target column must not be in the database yet. */
function checkNewColumns(plan: Plan, targetColumns: Set<string>, add: AddProblem): void {
  for (const column of plan.target.columns) {
    if (targetColumns.has(column.name)) {
      add(
        'target_column_exists',
        `The target column ${plan.target.table}.${column.name} is in the database.`,
      )
    }
  }
}

function checkMoveTarget(input: {
  plan: Plan
  target: TableInfo | undefined
  targetColumns: Set<string>
  key: string
  add: AddProblem
}): void {
  const { plan, target, targetColumns, key, add } = input
  if (!target) {
    add(
      'target_table_missing',
      `The target table ${plan.target.table} is not in the database. A move_field plan needs it.`,
    )
    return
  }
  const joinKey = plan.target.joinKey ?? key
  if (!targetColumns.has(joinKey)) {
    add('join_key_missing', `The join key ${plan.target.table}.${joinKey} is not in the database.`)
  }
  checkNewColumns(plan, targetColumns, add)
}

export type ProposeResult =
  | {
      ok: true
      planId: string
      planHash: string
      /** The files that `compile` writes. The version in a migration name is the time of the compile. */
      files: string[]
      warnings: string[]
      /** `checked`, or the reason why the plan has no check against the schema. */
      schemaCheck: string
      next: string
    }
  | { ok: false; problems: PlanProblem[]; schemaCheck: string }

/** The problems of the plan against the database of the app, and the words for the result. */
async function schemaProblems(
  config: Config,
  plan: Plan,
): Promise<{ problems: PlanProblem[]; schemaCheck: string }> {
  if (!config.databaseUrl) {
    return { problems: [], schemaCheck: 'not checked: BENCHDOG_MIGRATE_DATABASE_URL is not set' }
  }
  const urlDialect = dialectOfUrl(config.databaseUrl)
  const store =
    plan.shape === 'cross_store' ? (plan.target.store ?? plan.adapter.store) : plan.adapter.store
  if (urlDialect !== store) {
    return {
      problems: [
        {
          code: 'store_mismatch',
          message: `The plan is for ${store}. The database of the app is ${urlDialect}.`,
        },
      ],
      schemaCheck: 'not checked: the store of the plan is not the database of the app',
    }
  }
  const schema = await withMain(config, conn =>
    inspectSchema(conn, [...new Set([plan.source.table, plan.target.table])]),
  )
  return { problems: checkAgainstSchema(plan, schema), schemaCheck: 'checked' }
}

/**
 * `propose_plan`: checks the plan that the agent wrote. The steps are the JSON Schema, the
 * plan rules and the expressions, the schema of the database, then a compile. It writes no
 * file.
 */
export async function proposePlanTool(
  config: Config,
  args: { plan: string },
): Promise<ProposeResult> {
  let value: unknown
  try {
    value = parsePlanText(args.plan)
  } catch (error) {
    return {
      ok: false,
      problems: [{ code: 'yaml', message: (error as Error).message }],
      schemaCheck: 'not checked: the plan is not valid YAML',
    }
  }
  const checked = checkPlan(value)
  if (!checked.ok) {
    return { ...checked, schemaCheck: 'not checked: the plan has problems' }
  }
  const { plan } = checked
  const { problems, schemaCheck } = await schemaProblems(config, plan)
  const compiled = compilePlan(plan)
  if (!compiled.ok) problems.push(...compiled.problems)
  if (problems.length > 0 || !compiled.ok) return { ok: false, problems, schemaCheck }
  return {
    ok: true,
    planId: plan.id,
    planHash: compiled.manifest.planHash,
    files: compiled.files.map(file => file.path),
    warnings: compiled.warnings,
    schemaCheck,
    next: 'Run shadow_apply with the plan. Then save the plan in the app and run compile.',
  }
}

export type CompileToolResult =
  | { ok: true; files: string[]; planHash: string; warnings: string[] }
  | { ok: false; problems: PlanProblem[] }

/**
 * `compile`: writes the files of a plan into the app directory. It runs the function of
 * `benchdog migrate compile`, so the files are the same as the files of the command.
 */
export async function compileTool(args: {
  plan?: string
  planFile?: string
  dir: string
  contract?: boolean
}): Promise<CompileToolResult> {
  if ((args.plan === undefined) === (args.planFile === undefined)) {
    throw new ToolError('bad_arguments', 'Give plan (the text) or planFile (a path), not the two.')
  }
  const dir = resolve(args.dir)
  let temp: string | undefined
  let path: string
  if (args.plan !== undefined) {
    temp = await mkdtemp(join(tmpdir(), 'benchdog-migrate-mcp-'))
    path = join(temp, 'plan.yaml')
    await writeFile(path, args.plan)
  } else path = resolve(dir, args.planFile!)
  try {
    const result = await migrateCompile({
      dir,
      plan: path,
      ...(args.contract ? { contract: true } : {}),
    })
    const lines = result.output.split('\n')
    if (result.code !== 0) {
      const problems = lines.flatMap(line => {
        const found = /^ {2}(\w+): (.*)$/.exec(line)
        return found ? [{ code: found[1]!, message: found[2]! }] : []
      })
      return { ok: false, problems }
    }
    return {
      ok: true,
      files: lines.flatMap(line => /^wrote (.+)$/.exec(line)?.[1] ?? []),
      planHash: lines.flatMap(line => /^Plan hash: (.+)$/.exec(line)?.[1] ?? [])[0] ?? '',
      warnings: lines.flatMap(line => /^warning: (.+)$/.exec(line)?.[1] ?? []),
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ToolError('plan_file_missing', `The plan file ${path} is not there.`)
    }
    throw error
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true })
  }
}
