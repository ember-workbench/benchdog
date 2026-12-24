/** One column of a ledger table, in the terms that each migrator can write. */
export interface LedgerColumn {
  name: string
  type: 'string' | 'text' | 'integer' | 'bigint' | 'boolean' | 'date' | 'datetime'
  null?: boolean
  default?: string | number | boolean
  limit?: number
}

export interface LedgerTable {
  name: string
  /** `id` is a string that the app gives, or a number that the database gives. */
  primaryKey: 'string' | 'serial' | null
  columns: LedgerColumn[]
  indexes: { columns: string[]; unique?: boolean }[]
}

/**
 * The ledger: the tables in the app database that hold the state of each migration. Each
 * migrator adapter writes them as a native migration.
 */
export const LEDGER_TABLES: readonly LedgerTable[] = [
  {
    name: 'benchdog_migrations',
    primaryKey: 'string',
    columns: [
      { name: 'plan_hash', type: 'string', limit: 64 },
      { name: 'spec_version', type: 'integer' },
      { name: 'shape', type: 'string' },
      { name: 'phase', type: 'string' },
      { name: 'status', type: 'string', default: 'active' },
      { name: 'phase_entered_at', type: 'datetime' },
      { name: 'sync_mode', type: 'string' },
      { name: 'flag_key', type: 'string' },
      { name: 'owner', type: 'string' },
      { name: 'deadline', type: 'date', null: true },
      { name: 'finalized_by', type: 'string', null: true },
      { name: 'blocked_by', type: 'string', null: true },
      { name: 'last_audit_hash', type: 'string', null: true },
      { name: 'read_percent', type: 'integer', default: 0 },
      { name: 'created_at', type: 'datetime' },
      { name: 'updated_at', type: 'datetime' },
    ],
    indexes: [],
  },
  {
    name: 'benchdog_migration_jobs',
    primaryKey: 'serial',
    columns: [
      { name: 'migration_id', type: 'string' },
      { name: 'kind', type: 'string' },
      { name: 'status', type: 'string', default: 'pending' },
      { name: 'cursor', type: 'text', null: true },
      { name: 'batch_size', type: 'integer' },
      { name: 'rows_total', type: 'bigint', null: true },
      { name: 'rows_done', type: 'bigint', default: 0 },
      { name: 'attempts', type: 'integer', default: 0 },
      { name: 'throttle_reason', type: 'string', null: true },
      { name: 'last_error', type: 'text', null: true },
      { name: 'started_at', type: 'datetime', null: true },
      { name: 'finished_at', type: 'datetime', null: true },
      { name: 'updated_at', type: 'datetime' },
    ],
    indexes: [{ columns: ['migration_id', 'kind'] }],
  },
  {
    name: 'benchdog_migration_checks',
    primaryKey: 'serial',
    columns: [
      { name: 'migration_id', type: 'string' },
      { name: 'kind', type: 'string' },
      { name: 'direction', type: 'string' },
      { name: 'name', type: 'string', null: true },
      { name: 'rows_compared', type: 'bigint', default: 0 },
      { name: 'mismatches', type: 'bigint', default: 0 },
      { name: 'sample_keys', type: 'text', null: true },
      { name: 'ran_at', type: 'datetime' },
    ],
    indexes: [{ columns: ['migration_id', 'kind', 'direction'] }],
  },
  {
    name: 'benchdog_migration_counters',
    primaryKey: 'serial',
    columns: [
      { name: 'migration_id', type: 'string' },
      { name: 'kind', type: 'string' },
      { name: 'direction', type: 'string' },
      { name: 'bucket_at', type: 'datetime' },
      { name: 'compared', type: 'bigint', default: 0 },
      { name: 'mismatches', type: 'bigint', default: 0 },
    ],
    indexes: [{ columns: ['migration_id', 'kind', 'direction', 'bucket_at'], unique: true }],
  },
  {
    name: 'benchdog_migration_writers',
    primaryKey: 'serial',
    columns: [
      { name: 'migration_id', type: 'string' },
      { name: 'service', type: 'string' },
      { name: 'build', type: 'string' },
      { name: 'dual_write_ready', type: 'boolean', default: false },
      { name: 'last_seen_at', type: 'datetime' },
    ],
    indexes: [{ columns: ['migration_id', 'service', 'build'], unique: true }],
  },
  {
    name: 'benchdog_migration_events',
    primaryKey: 'serial',
    columns: [
      { name: 'migration_id', type: 'string' },
      { name: 'action', type: 'string' },
      { name: 'from_phase', type: 'string', null: true },
      { name: 'to_phase', type: 'string' },
      { name: 'from_status', type: 'string', null: true },
      { name: 'to_status', type: 'string' },
      { name: 'actor_kind', type: 'string' },
      { name: 'actor_id', type: 'string' },
      { name: 'approved_by', type: 'string', null: true },
      { name: 'reason', type: 'text', null: true },
      { name: 'hash', type: 'string', limit: 64 },
      { name: 'at', type: 'datetime' },
    ],
    indexes: [{ columns: ['migration_id', 'at'] }],
  },
  {
    name: 'benchdog_migration_tombstones',
    primaryKey: 'serial',
    columns: [
      { name: 'migration_id', type: 'string' },
      { name: 'key', type: 'string' },
      { name: 'deleted_at', type: 'datetime' },
    ],
    indexes: [{ columns: ['migration_id', 'key'], unique: true }],
  },
]
