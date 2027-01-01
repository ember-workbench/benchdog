import type { Plan, TargetColumn } from '../types.js'
import { LEDGER_TABLES } from './ledger.js'
import type { LedgerColumn, LedgerTable } from './ledger.js'
import type { MigrationRef, MigrationSource, WrittenMigration } from './manifest.js'
import { linkOf } from './statements-two.js'
import type { TriggerSql } from './triggers.js'

export interface RailsOptions {
  /** The version of `ActiveRecord::Migration[...]`, for example `7.1`. */
  railsVersion: string
  /** The time of the migration version. */
  now: Date
  /** The versions that the app has. A new migration takes the next free one. */
  taken?: readonly string[]
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** A Rails migration version: the UTC time as `YYYYMMDDHHMMSS`. */
export function railsVersion(now: Date, offsetSeconds = 0): string {
  const d = new Date(now.getTime() + offsetSeconds * 1000)
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  )
}

const camel = (snake: string): string =>
  snake
    .split('_')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')

/** The model that Rails gives a table: `customers` gives `Customer`. */
export function railsModelName(table: string): string {
  const parts = table.split('_')
  const last = parts.pop() ?? ''
  let singular = last
  if (/ies$/.test(last)) singular = `${last.slice(0, -3)}y`
  else if (/(ses|xes|zes|ches|shes)$/.test(last)) singular = last.slice(0, -2)
  else if (/s$/.test(last) && !/ss$/.test(last)) singular = last.slice(0, -1)
  return camel([...parts, singular].join('_'))
}

/** The first version at or after the time that the app does not have. */
function freeVersion(options: RailsOptions, offsetSeconds = 0): string {
  let offset = offsetSeconds
  while ((options.taken ?? []).includes(railsVersion(options.now, offset))) offset++
  return railsVersion(options.now, offset)
}

const ref = (version: string, name: string): MigrationRef => ({
  version,
  name,
  file: `db/migrate/${version}_${name}.rb`,
})

const header = (lines: string[]): string => lines.map(line => `# ${line}`).join('\n')

const rubyValue = (value: string | number | boolean): string =>
  typeof value === 'string' ? `"${value}"` : String(value)

function ledgerColumn(column: LedgerColumn): string {
  const options = [`null: ${column.null === true}`]
  if (column.limit !== undefined) options.push(`limit: ${column.limit}`)
  if (column.default !== undefined) options.push(`default: ${rubyValue(column.default)}`)
  return `      t.${column.type} :${column.name}, ${options.join(', ')}`
}

/** The Ruby code that makes one table of the ledger, and its indexes. */
function ledgerTable(table: LedgerTable): string {
  const id = table.primaryKey === 'string' ? ', id: :string' : ''
  const indexes = table.indexes.map(index => {
    const columns = index.columns.map(column => `:${column}`).join(', ')
    const name = `idx_${table.name.replace('benchdog_migration', 'bdm')}_${index.columns.join('_')}`
    return `    add_index :${table.name}, [${columns}], name: "${name.slice(0, 63)}"${index.unique ? ', unique: true' : ''}`
  })
  return [
    `    create_table :${table.name}${id} do |t|`,
    ...table.columns.map(ledgerColumn),
    '    end',
    ...indexes,
  ].join('\n')
}

/** The migration that makes the ledger tables. `benchdog migrate init` writes it. */
export function railsLedgerMigration(options: RailsOptions): WrittenMigration {
  const migration = ref(freeVersion(options), 'create_benchdog_migrate_ledger')
  const content = `${header([
    'Benchdog Migrate: the ledger. These tables hold the phase, the jobs, the checks, the',
    'writers and the events of each migration. Benchdog wrote this file.',
  ])}
class CreateBenchdogMigrateLedger < ActiveRecord::Migration[${options.railsVersion}]
  def change
${LEDGER_TABLES.map(ledgerTable).join('\n\n')}
  end
end
`
  return { ref: migration, content }
}

const RAILS_TYPES: Record<string, string> = {
  text: 'text',
  string: 'string',
  integer: 'integer',
  bigint: 'bigint',
  decimal: 'decimal',
  float: 'float',
  boolean: 'boolean',
  date: 'date',
  datetime: 'datetime',
  json: 'jsonb',
  uuid: 'uuid',
  binary: 'binary',
}

/** The type and the options of a target column, as Ruby. */
function columnArgs(column: TargetColumn, store: string): string {
  const type = column.type === 'json' && store !== 'postgres' ? 'json' : RAILS_TYPES[column.type]
  // The expand step adds each column as nullable. The contract step sets NOT NULL.
  const options = ['null: true']
  if (column.limit !== undefined) options.push(`limit: ${column.limit}`)
  if (column.precision !== undefined) options.push(`precision: ${column.precision}`)
  if (column.scale !== undefined) options.push(`scale: ${column.scale}`)
  return `:${column.name}, :${type}, ${options.join(', ')}`
}

const addColumn = (table: string, column: TargetColumn, store: string): string =>
  `    add_column :${table}, ${columnArgs(column, store)}`

/** The new table of a table rewrite. It has the key of the old table. */
function createTable(plan: Plan): string {
  const columns = plan.target.columns.map(
    column => `      t.column ${columnArgs(column, plan.adapter.store)}`,
  )
  return `    create_table :${plan.target.table}, id: false do |t|
      t.bigint :${linkOf(plan)}, null: false, primary_key: true
${columns.join('\n')}
    end`
}

/** Ruby code that runs SQL statements. The heredoc has no interpolation. */
const executes = (statements: readonly string[], indent: string): string =>
  statements.map(sql => `${indent}execute <<~'SQL'\n${indent}  ${sql}\n${indent}SQL`).join('\n')

/** The Ruby code that makes the sync triggers, and that removes them in the down direction. */
const syncBlock = (triggers: TriggerSql): string => `
    # The sync triggers: they keep the two sides equal for each write.
    reversible do |dir|
      dir.up do
${executes(triggers.create, '        ')}
      end
      dir.down do
${executes(triggers.drop, '        ')}
      end
    end`

/** The Ruby code that makes the new side: a new table, or new columns. */
function newSide(plan: Plan): string {
  if (plan.shape === 'table_rewrite') return createTable(plan)
  const { table, columns } = plan.target
  return columns.map(column => addColumn(table, column, plan.adapter.store)).join('\n')
}

/**
 * The pre-deploy migration: it adds the target columns of a same-table plan, and the sync
 * triggers when the plan has them.
 */
export function railsExpandMigration(
  { plan, hash, triggers }: MigrationSource,
  options: RailsOptions,
  previous: MigrationRef | null,
): WrittenMigration {
  const name = `benchdog_${plan.id}_expand`
  const migration = previous ?? ref(freeVersion(options), name)
  const content = `${header([
    `Benchdog Migrate: ${plan.id}, expand (pre-deploy). Benchdog wrote this file from the plan.`,
    `Plan hash: ${hash}`,
    'Do not edit it. Change the plan, then run `benchdog migrate compile` again.',
  ])}
class ${camel(name)} < ActiveRecord::Migration[${options.railsVersion}]
  def change
${newSide(plan)}${triggers ? syncBlock(triggers) : ''}
  end
end
`
  return { ref: migration, content }
}

/** The Ruby code that sets NOT NULL on one column of the new side. */
function setNotNull(plan: Plan, { name }: TargetColumn): string[] {
  const table = plan.target.table
  const change = `    change_column_null :${table}, :${name}, false`
  // Only PostgreSQL can validate a CHECK first, and then set NOT NULL with no long lock.
  if (plan.adapter.store !== 'postgres') return [change]
  const constraint = `bdm_${plan.id}_${name}_not_null`.slice(0, 63)
  return [
    `    add_check_constraint :${table}, "${name} IS NOT NULL", name: "${constraint}", validate: false`,
    `    validate_check_constraint :${table}, name: "${constraint}"`,
    change,
    `    remove_check_constraint :${table}, name: "${constraint}"`,
  ]
}

/** What the contract step removes: its name for a person, the method of Rails and the calls. */
function removal({ shape, source }: Plan): { side: string; method: string; calls: string[] } {
  // A table rewrite removes the old table. The other shapes remove the old columns.
  if (shape === 'table_rewrite') {
    return { side: 'table', method: 'drop_table', calls: [`      drop_table :${source.table}`] }
  }
  const calls = source.columns.map(column => `      remove_column :${source.table}, :${column}`)
  return { side: 'columns', method: 'remove_column', calls }
}

/** The steps of the contract migration between the ledger guard and the removal. */
function beforeRemoval({ plan, triggers }: MigrationSource): string {
  const drops = triggers
    ? ['    # The sync triggers go before the old columns go.', executes(triggers.drop, '    ')]
    : []
  const required = plan.target.columns.filter(column => column.nullable === false)
  const lines = [...drops, ...required.flatMap(column => setNotNull(plan, column))]
  return lines.map(line => `${line}\n`).join('')
}

/**
 * The post-deploy migration: it removes the source columns. It starts with the ledger guard,
 * so it fails when the migration is not in the `cleanup_merged` phase.
 */
export function railsContractMigration(
  source: MigrationSource,
  options: RailsOptions,
  previous: MigrationRef | null,
): WrittenMigration {
  const { plan, hash } = source
  const name = `benchdog_${plan.id}_contract`
  // One second after the expand version, so that the two files of one compile keep their order.
  const migration = previous ?? ref(freeVersion(options, 1), name)
  const { side, method, calls } = removal(plan)
  const content = `${header([
    `Benchdog Migrate: ${plan.id}, contract (post-deploy). Benchdog wrote this file from the plan.`,
    `Plan hash: ${hash}`,
    `It removes the old ${side}. There is no way back from it without a restore.`,
  ])}
class ${camel(name)} < ActiveRecord::Migration[${options.railsVersion}]
  disable_ddl_transaction!

  def up
    # The ledger guard: this migration fails when the phase is not cleanup_merged.
    Benchdog::Migrate.guard!("${plan.id}", phase: "cleanup_merged", plan_hash: "${hash}")
${beforeRemoval(source)}    benchdog_safety_assured do
${calls.join('\n')}
    end
    Benchdog::Migrate.contracted!("${plan.id}")
  end

  def down
    raise ActiveRecord::IrreversibleMigration, "Benchdog Migrate: ${plan.id} removed the old ${side}."
  end

  private

  # strong_migrations stops ${method}. The ledger guard is the check here.
  def benchdog_safety_assured(&block)
    respond_to?(:safety_assured) ? safety_assured(&block) : yield
  end
end
`
  return { ref: migration, content }
}
