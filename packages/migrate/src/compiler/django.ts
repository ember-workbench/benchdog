import { quoteName } from '../expr.js'
import type { Plan, TargetColumn } from '../types.js'
import { LEDGER_TABLES } from './ledger.js'
import type { LedgerColumn, LedgerTable } from './ledger.js'
import type { MigrationRef, MigrationSource, WrittenMigration } from './manifest.js'
import type { TriggerSql } from './triggers.js'

export interface DjangoOptions {
  /** The label of the Django app that has the model, for example `shop`. */
  app: string
  /** The directory of the app, from the root of the project. The default is the label. */
  appDir: string
  /** The class name of the model, for example `Customer`. */
  model: string
  /** The name of the last migration of the app, for example `0007_add_notes`. */
  latest: string | null
  /** The names of the migrations that the app has. */
  taken?: readonly string[]
}

const camel = (snake: string): string =>
  snake
    .split('_')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')

/**
 * The app label and the model that Django gives a table: `shop_customer` gives the app `shop`
 * and the model `Customer`. A table with a custom `db_table` needs the options of the CLI.
 */
export function djangoModelOf(table: string): { app: string; model: string } {
  const index = table.indexOf('_')
  if (index <= 0) return { app: table, model: camel(table) }
  return { app: table.slice(0, index), model: camel(table.slice(index + 1)) }
}

/** The next migration number of the app, as `0008`. */
function nextNumber(options: DjangoOptions, offset = 0): string {
  const numbers = [...(options.taken ?? []), options.latest ?? '']
    .map(name => /^(\d+)_/.exec(name)?.[1])
    .filter((digits): digits is string => digits !== undefined)
    .map(Number)
  return String(Math.max(0, ...numbers) + 1 + offset).padStart(4, '0')
}

const ref = (options: DjangoOptions, number: string, suffix: string): MigrationRef => {
  const name = `${number}_${suffix}`
  return { version: number, name, file: `${options.appDir}/migrations/${name}.py` }
}

const header = (lines: string[]): string => lines.map(line => `# ${line}`).join('\n')

const FIELDS: Record<TargetColumn['type'], string> = {
  text: 'TextField',
  string: 'CharField',
  integer: 'IntegerField',
  bigint: 'BigIntegerField',
  decimal: 'DecimalField',
  float: 'FloatField',
  boolean: 'BooleanField',
  date: 'DateField',
  datetime: 'DateTimeField',
  json: 'JSONField',
  uuid: 'UUIDField',
  binary: 'BinaryField',
}

/** The Django field of a target column. The expand step adds each column as nullable. */
export function djangoField(column: TargetColumn, nullable: boolean): string {
  const options: string[] = []
  if (column.type === 'string') options.push(`max_length=${column.limit ?? 255}`)
  if (column.type === 'decimal') {
    options.push(`max_digits=${column.precision ?? 10}`, `decimal_places=${column.scale ?? 0}`)
  }
  if (nullable) options.push('null=True')
  return `models.${FIELDS[column.type]}(${options.join(', ')})`
}

/** A Python list of string literals. A JSON string is also a Python string. */
const pythonList = (items: readonly string[], indent: string): string =>
  `[\n${items.map(item => `${indent}    ${JSON.stringify(item)},`).join('\n')}\n${indent}]`

const dependencies = (app: string, latest: string | null): string =>
  latest === null ? '[]' : `[("${app}", "${latest}")]`

const addSyncTriggers = (triggers: TriggerSql): string => `
        # The sync triggers: they keep the two sides equal for each write.
        migrations.RunSQL(
            sql=${pythonList(triggers.create, '            ')},
            reverse_sql=${pythonList(triggers.drop, '            ')},
        ),`

/** The pre-deploy migration: it adds the target columns of a same-table plan. */
export function djangoExpandMigration(
  { plan, hash, triggers }: MigrationSource,
  options: DjangoOptions,
  previous: MigrationRef | null,
): WrittenMigration {
  const migration = previous ?? ref(options, nextNumber(options), `benchdog_${plan.id}_expand`)
  const fields = plan.target.columns.map(
    column => `        migrations.AddField(
            model_name="${options.model.toLowerCase()}",
            name="${column.name}",
            field=${djangoField(column, true)},
        ),`,
  )
  const content = `${header([
    `Benchdog Migrate: ${plan.id}, expand (pre-deploy). Benchdog wrote this file from the plan.`,
    `Plan hash: ${hash}`,
    'Do not edit it. Change the plan, then run `benchdog migrate compile` again.',
    `Add the same fields to the model ${options.app}.${options.model}.`,
  ])}
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = ${dependencies(options.app, options.latest)}

    operations = [
${fields.join('\n')}${triggers ? addSyncTriggers(triggers) : ''}
    ]
`
  return { ref: migration, content }
}

/** A RunSQL with no way back, for the database operations of `validatedNotNull`. */
const runSql = (sql: string): string => `                migrations.RunSQL(
                    "${sql}",
                    migrations.RunSQL.noop,
                ),`

/**
 * Sets NOT NULL on PostgreSQL. A validated CHECK lets PostgreSQL set NOT NULL without a scan
 * under a strong lock. `alter` is the change of the model.
 */
function validatedNotNull(plan: Plan, column: TargetColumn, alter: string): string {
  const q = (name: string): string => quoteName(name, 'postgres').replaceAll('"', '\\"')
  const table = q(plan.target.table)
  const constraint = q(`bdm_${plan.id}_${column.name}_not_null`.slice(0, 63))
  const name = q(column.name)
  const statements = [
    `ALTER TABLE ${table} ADD CONSTRAINT ${constraint} CHECK (${name} IS NOT NULL) NOT VALID`,
    `ALTER TABLE ${table} VALIDATE CONSTRAINT ${constraint}`,
    `ALTER TABLE ${table} ALTER COLUMN ${name} SET NOT NULL`,
    `ALTER TABLE ${table} DROP CONSTRAINT ${constraint}`,
  ]
  return `        migrations.SeparateDatabaseAndState(
            database_operations=[
${statements.map(runSql).join('\n')}
            ],
            state_operations=[
                ${alter}
            ],
        ),`
}

/** The operation that sets NOT NULL on one column of the new side. */
function setNotNull(plan: Plan, column: TargetColumn, model: string): string {
  const alter = `migrations.AlterField(
                    model_name="${model}",
                    name="${column.name}",
                    field=${djangoField(column, false)},
                ),`
  return plan.adapter.store === 'postgres'
    ? validatedNotNull(plan, column, alter)
    : `        ${alter.replaceAll('\n        ', '\n')}`
}

const dropSyncTriggers = (triggers: TriggerSql): string =>
  `        # The sync triggers go before the old columns go.
        migrations.RunSQL(sql=${pythonList(triggers.drop, '        ')}),`

const requiredColumns = (plan: Plan): TargetColumn[] =>
  plan.target.columns.filter(column => column.nullable === false)

/** The operations between the ledger guard and the mark of the contracted phase. */
const contractSteps = ({ plan, triggers }: MigrationSource, model: string): string[] => [
  ...(triggers ? [dropSyncTriggers(triggers)] : []),
  ...requiredColumns(plan).map(column => setNotNull(plan, column, model)),
  ...plan.source.columns.map(
    column => `        migrations.RemoveField(model_name="${model}", name="${column}"),`,
  ),
]

/**
 * The post-deploy migration: it removes the source columns. It starts with the ledger guard,
 * so it fails when the migration is not in the `cleanup_merged` phase.
 */
export function djangoContractMigration(
  source: MigrationSource,
  options: DjangoOptions,
  previous: MigrationRef | null,
  expand: MigrationRef,
): WrittenMigration {
  const { plan, hash } = source
  // The contract comes after the expand, and after each migration that the app has now.
  const latest =
    options.latest !== null && options.latest > expand.name ? options.latest : expand.name
  const number = nextNumber({ ...options, latest })
  const migration = previous ?? ref(options, number, `benchdog_${plan.id}_contract`)
  const content = `${header([
    `Benchdog Migrate: ${plan.id}, contract (post-deploy). Benchdog wrote this file from the plan.`,
    `Plan hash: ${hash}`,
    'It removes the old columns. There is no way back from it without a restore.',
  ])}
from django.db import migrations${requiredColumns(plan).length > 0 ? ', models' : ''}

from benchdog_migrate.django import contracted, guard


def check_ledger(apps, schema_editor):
    """The ledger guard: this migration fails when the phase is not cleanup_merged."""
    guard("${plan.id}", phase="cleanup_merged", plan_hash="${hash}")


def mark_contracted(apps, schema_editor):
    contracted("${plan.id}")


class Migration(migrations.Migration):
    atomic = False

    dependencies = ${dependencies(options.app, latest)}

    operations = [
        migrations.RunPython(check_ledger),
${contractSteps(source, options.model.toLowerCase()).join('\n')}
        migrations.RunPython(mark_contracted),
    ]
`
  return { ref: migration, content }
}

const LEDGER_MODELS: Record<string, string> = {
  benchdog_migrations: 'BenchdogMigration',
  benchdog_migration_jobs: 'MigrationJob',
  benchdog_migration_checks: 'MigrationCheck',
  benchdog_migration_counters: 'MigrationCounter',
  benchdog_migration_writers: 'MigrationWriter',
  benchdog_migration_events: 'MigrationEvent',
  benchdog_migration_tombstones: 'MigrationTombstone',
}

const LEDGER_FIELDS: Record<LedgerColumn['type'], string> = {
  string: 'CharField',
  text: 'TextField',
  integer: 'IntegerField',
  bigint: 'BigIntegerField',
  boolean: 'BooleanField',
  date: 'DateField',
  datetime: 'DateTimeField',
}

const pythonValue = (value: string | number | boolean): string => {
  if (typeof value === 'string') return `"${value}"`
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  return String(value)
}

function ledgerField(column: LedgerColumn): string {
  const options: string[] = []
  if (column.type === 'string') options.push(`max_length=${column.limit ?? 255}`)
  if (column.null === true) options.push('null=True')
  if (column.default !== undefined) options.push(`default=${pythonValue(column.default)}`)
  return `models.${LEDGER_FIELDS[column.type]}(${options.join(', ')})`
}

const ledgerKey = (table: LedgerTable, migration: boolean): string => {
  if (table.primaryKey === 'string') {
    return `models.CharField(max_length=255, primary_key=True${migration ? ', serialize=False' : ''})`
  }
  // The same field as the model has, so that makemigrations finds no change.
  return `models.BigAutoField(primary_key=True${migration ? ', serialize=False' : ''})`
}

/** The indexes of a ledger table. A Django index name has 30 characters or fewer. */
function ledgerIndexes(table: LedgerTable): { indexes: string[]; constraints: string[] } {
  const short = table.name.replace('benchdog_migration_', '')
  const indexes: string[] = []
  const constraints: string[] = []
  table.indexes.forEach((index, n) => {
    const fields = `[${index.columns.map(column => `"${column}"`).join(', ')}]`
    if (index.unique) {
      constraints.push(
        `models.UniqueConstraint(fields=${fields}, name="bdm_${short}_${n + 1}_uniq")`,
      )
    } else {
      indexes.push(`models.Index(fields=${fields}, name="bdm_${short}_${n + 1}_idx")`)
    }
  })
  return { indexes, constraints }
}

const LEDGER_HEADER = [
  'Benchdog Migrate: the ledger. These tables hold the phase, the jobs, the checks, the',
  'writers and the events of each migration. The compiler of Benchdog wrote this file',
  '(packages/migrate). Do not edit it.',
]

/** The model class of one table of the ledger. */
function ledgerModel(table: LedgerTable): string {
  const { indexes, constraints } = ledgerIndexes(table)
  const meta = [
    `        db_table = "${table.name}"`,
    ...(indexes.length > 0 ? [`        indexes = [${indexes.join(', ')}]`] : []),
    ...(constraints.length > 0 ? [`        constraints = [${constraints.join(', ')}]`] : []),
  ]
  return `class ${LEDGER_MODELS[table.name]}(models.Model):
    id = ${ledgerKey(table, false)}
${table.columns.map(column => `    ${column.name} = ${ledgerField(column)}`).join('\n')}

    class Meta:
${meta.join('\n')}
`
}

/** The operation that makes one table of the ledger. */
function createLedgerModel(table: LedgerTable): string {
  const { indexes, constraints } = ledgerIndexes(table)
  const options = [
    `                "db_table": "${table.name}",`,
    ...(indexes.length > 0 ? [`                "indexes": [${indexes.join(', ')}],`] : []),
    ...(constraints.length > 0
      ? [`                "constraints": [${constraints.join(', ')}],`]
      : []),
  ]
  return `        migrations.CreateModel(
            name="${LEDGER_MODELS[table.name]}",
            fields=[
                ("id", ${ledgerKey(table, true)}),
${table.columns.map(column => `                ("${column.name}", ${ledgerField(column)}),`).join('\n')}
            ],
            options={
${options.join('\n')}
            },
        ),`
}

/**
 * The Django app of the ledger: its models and its first migration. The `benchdog-migrate`
 * Python package has these two files. A test of the package compares them with this output.
 */
export function djangoLedgerFiles(): { path: string; content: string }[] {
  return [
    {
      path: 'benchdog_migrate/django/models.py',
      content: `${header(LEDGER_HEADER)}
from django.db import models


${LEDGER_TABLES.map(ledgerModel).join('\n\n')}`,
    },
    {
      path: 'benchdog_migrate/django/migrations/0001_initial.py',
      content: `${header(LEDGER_HEADER)}
from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True

    dependencies = []

    operations = [
${LEDGER_TABLES.map(createLedgerModel).join('\n')}
    ]
`,
    },
  ]
}
