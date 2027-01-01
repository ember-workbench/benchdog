import { backfillConfig, verifyPolicy } from '../plan.js'
import { targetStore } from '../plan.js'
import type {
  BackfillConfig,
  CompareRules,
  Plan,
  Shape,
  StoreName,
  Transform,
  VerifyPolicy,
} from '../types.js'
import type { Dialect } from '../expr.js'
import { planHash } from './load.js'
import type { PlanExpressions } from './load.js'
import { sameTableStatements } from './statements.js'
import {
  checkCrossStore,
  crossStoreStatements,
  outboxTable,
  plainMapping,
} from './statements-cross.js'
import { linkOf, targetAlias, twoTableStatements } from './statements-two.js'
import type { ParamStyle, Statement } from './statements.js'
import { syncTriggers } from './triggers.js'
import { UnsupportedError } from './unsupported.js'

export { UnsupportedError } from './unsupported.js'
import type { TriggerSql } from './triggers.js'

/** A native migration file that the compiler wrote. */
export interface MigrationRef {
  version: string
  file: string
  name: string
}

/** What each migration of a plan is written from. */
export interface MigrationSource {
  plan: Plan
  /** The hash of the plan, for the header and for the ledger guard. */
  hash: string
  triggers: TriggerSql | null
}

/** A native migration with its text. */
export interface WrittenMigration {
  ref: MigrationRef
  content: string
}

/**
 * The compiled form of a plan: `benchdog/migrate/<id>.lock.json` in the app repo. The runtime
 * of each language reads it. It does not read the plan file.
 */
export interface Manifest {
  spec: 1
  id: string
  planHash: string
  shape: Shape
  migrator: Plan['adapter']['migrator']
  store: Plan['adapter']['store']
  source: { table: string; key: string; columns: string[] }
  target: {
    table: string
    key: string
    columns: string[]
    joinKey?: string
    /** Two tables: the column of the target table that has the key of the source row. */
    link?: string
    /** Two tables: the name of each target column in a row that has the two sides. */
    aliases?: Record<string, string>
  }
  /** The hook of each direction, or null when the direction uses SQL expressions. */
  forwardHook: string | null
  reverseHook: string | null
  sync: { mode: 'app' | 'trigger'; bulkGuard: 'patch' | 'lint' | 'off'; triggerNet: boolean }
  backfill: BackfillConfig & { runner: 'sidekiq' | 'celery' | 'bullmq' | 'cli' }
  policy: VerifyPolicy
  ramp: number[]
  compare: CompareRules
  invariants: { name: string; expr: string }[]
  flag: string
  owner: string
  deadline: string | null
  paramStyle: ParamStyle
  statements: Record<string, Statement>
  /**
   * A cross-store plan: the source store, the prefix of its keys, the outbox table, and the
   * column mapping of each direction (null when the direction has a hook).
   */
  crossStore?: {
    sourceStore: 'redis'
    prefix: string
    outbox: string
    forward: Record<string, string> | null
    reverse: Record<string, string> | null
  }
  /** The sync triggers of the plan, or null. The expand migration makes them. */
  triggers: TriggerSql | null
  migrations: { expand: MigrationRef | null; contract: MigrationRef | null }
  /** Settings of the migrator adapter, for example the model of a Rails app. */
  host: Record<string, string>
}

const DIALECTS: Partial<Record<StoreName, Dialect>> = {
  postgres: 'postgres',
  mysql: 'mysql',
  sqlite: 'sqlite',
}

const PARAM_STYLES: Record<Plan['adapter']['migrator'], Partial<Record<Dialect, ParamStyle>>> = {
  rails: { postgres: 'numbered', mysql: 'question', sqlite: 'question' },
  django: { postgres: 'format', mysql: 'format', sqlite: 'format' },
  alembic: { postgres: 'format', mysql: 'format', sqlite: 'question' },
  prisma: { postgres: 'numbered', mysql: 'question', sqlite: 'question' },
  drizzle: { postgres: 'numbered', mysql: 'question', sqlite: 'question' },
  kysely: { postgres: 'numbered', mysql: 'question', sqlite: 'question' },
  sql: { postgres: 'numbered', mysql: 'question', sqlite: 'question' },
  salesforce: {},
}

/** The migrators that take SQL statements. A cross-store plan needs one of them. */
const SQL_FAMILY: readonly Plan['adapter']['migrator'][] = [
  'sql',
  'prisma',
  'drizzle',
  'kysely',
  'alembic',
]

/** The SQL dialect of the store of a plan. */
export function dialectOf(plan: Plan): Dialect {
  // The SQL of a cross-store plan is for its target store.
  const store = plan.shape === 'cross_store' ? targetStore(plan) : plan.adapter.store
  const dialect = DIALECTS[store]
  if (!dialect) throw new UnsupportedError(`The store ${store} has no SQL dialect.`)
  return dialect
}

/** True for a shape that has its source and its target in two tables of one store. */
const hasTwoTables = ({ shape }: Plan): boolean =>
  shape === 'move_field' || shape === 'table_rewrite'

function checkCrossMigrator(plan: Plan): void {
  checkCrossStore(plan)
  if (!SQL_FAMILY.includes(plan.adapter.migrator)) {
    throw new UnsupportedError(
      `The compiler does not write a cross-store plan for ${plan.adapter.migrator} yet.`,
    )
  }
}

function checkTwoTables(plan: Plan): void {
  if (plan.adapter.migrator === 'django') {
    throw new UnsupportedError(
      `The compiler does not write the shape ${plan.shape} for Django yet.`,
    )
  }
  if (plan.sync?.mode === 'trigger' || plan.sync?.triggerNet === true) {
    throw new UnsupportedError(
      `The compiler does not write sync triggers for the shape ${plan.shape} yet. Use sync.mode: app.`,
    )
  }
}

/** Refuses a shape that the compiler does not write for the migrator and the sync of the plan. */
function checkShape(plan: Plan): void {
  if (plan.shape === 'cross_store') checkCrossMigrator(plan)
  if (hasTwoTables(plan)) checkTwoTables(plan)
}

function paramStyleOf(plan: Plan, dialect: Dialect): ParamStyle {
  const paramStyle = PARAM_STYLES[plan.adapter.migrator][dialect]
  if (!paramStyle) {
    throw new UnsupportedError(
      `The compiler does not write ${plan.adapter.migrator} on ${plan.adapter.store} yet.`,
    )
  }
  return paramStyle
}

function manifestTarget(plan: Plan, key: string): Manifest['target'] {
  const { table, joinKey } = plan.target
  const columns = plan.target.columns.map(column => column.name)
  return {
    table,
    key: plan.target.key ?? key,
    columns,
    ...(joinKey === undefined ? {} : { joinKey }),
    ...(hasTwoTables(plan)
      ? {
          link: linkOf(plan),
          aliases: Object.fromEntries(columns.map(name => [name, targetAlias(name)])),
        }
      : {}),
  }
}

const manifestSync = (sync: NonNullable<Plan['sync']>): Manifest['sync'] => ({
  mode: sync.mode ?? 'app',
  bulkGuard: sync.bulkGuard ?? 'patch',
  triggerNet: sync.triggerNet ?? false,
})

const hookOf = (transform: Transform): string | null =>
  'hook' in transform ? transform.hook : null

/** The part of a manifest that comes from the `verify` section of a plan. */
function manifestVerify(plan: Plan): Pick<Manifest, 'policy' | 'ramp' | 'compare' | 'invariants'> {
  const verify = plan.verify ?? {}
  return {
    policy: verifyPolicy(plan),
    ramp: verify.shadowReads?.ramp ?? [100],
    compare: verify.compare ?? {},
    invariants: (verify.invariants ?? []).map((expr, index) => ({
      name: `invariant${index + 1}`,
      expr,
    })),
  }
}

const crossStoreOf = (
  plan: Plan,
  expressions: PlanExpressions,
): NonNullable<Manifest['crossStore']> => ({
  sourceStore: 'redis',
  prefix: plan.source.table,
  outbox: outboxTable(plan.id),
  forward: plainMapping(expressions.forward, 'transform.forward'),
  reverse: plainMapping(expressions.reverse, 'transform.reverse'),
})

const STATEMENTS = {
  same_table: sameTableStatements,
  move_field: twoTableStatements,
  table_rewrite: twoTableStatements,
  cross_store: crossStoreStatements,
} satisfies Record<Shape, unknown>

export function buildManifest(
  plan: Plan,
  expressions: PlanExpressions,
  host: Record<string, string>,
  migrations: Manifest['migrations'],
): Manifest {
  checkShape(plan)
  const dialect = dialectOf(plan)
  const paramStyle = paramStyleOf(plan, dialect)
  const key = plan.source.key ?? 'id'
  return {
    spec: 1,
    id: plan.id,
    planHash: planHash(plan),
    shape: plan.shape,
    migrator: plan.adapter.migrator,
    store: plan.adapter.store,
    source: { table: plan.source.table, key, columns: plan.source.columns },
    target: manifestTarget(plan, key),
    forwardHook: hookOf(plan.transform.forward),
    reverseHook: hookOf(plan.transform.reverse),
    sync: manifestSync(plan.sync ?? {}),
    backfill: { ...backfillConfig(plan), runner: plan.backfill?.runner ?? 'cli' },
    ...manifestVerify(plan),
    flag: plan.flag,
    owner: plan.owner,
    deadline: plan.deadline ?? null,
    paramStyle,
    statements: STATEMENTS[plan.shape](plan, expressions, { dialect, paramStyle }),
    ...(plan.shape === 'cross_store'
      ? { crossStore: crossStoreOf(plan, expressions), triggers: null }
      : { triggers: syncTriggers(plan, expressions, dialect) }),
    migrations,
    host,
  }
}
