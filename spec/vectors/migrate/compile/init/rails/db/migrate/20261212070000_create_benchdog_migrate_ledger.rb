# Benchdog Migrate: the ledger. These tables hold the phase, the jobs, the checks, the
# writers and the events of each migration. Benchdog wrote this file.
class CreateBenchdogMigrateLedger < ActiveRecord::Migration[7.1]
  def change
    create_table :benchdog_migrations, id: :string do |t|
      t.string :plan_hash, null: false, limit: 64
      t.integer :spec_version, null: false
      t.string :shape, null: false
      t.string :phase, null: false
      t.string :status, null: false, default: "active"
      t.datetime :phase_entered_at, null: false
      t.string :sync_mode, null: false
      t.string :flag_key, null: false
      t.string :owner, null: false
      t.date :deadline, null: true
      t.string :finalized_by, null: true
      t.string :blocked_by, null: true
      t.string :last_audit_hash, null: true
      t.integer :read_percent, null: false, default: 0
      t.datetime :created_at, null: false
      t.datetime :updated_at, null: false
    end

    create_table :benchdog_migration_jobs do |t|
      t.string :migration_id, null: false
      t.string :kind, null: false
      t.string :status, null: false, default: "pending"
      t.text :cursor, null: true
      t.integer :batch_size, null: false
      t.bigint :rows_total, null: true
      t.bigint :rows_done, null: false, default: 0
      t.integer :attempts, null: false, default: 0
      t.string :throttle_reason, null: true
      t.text :last_error, null: true
      t.datetime :started_at, null: true
      t.datetime :finished_at, null: true
      t.datetime :updated_at, null: false
    end
    add_index :benchdog_migration_jobs, [:migration_id, :kind], name: "idx_bdm_jobs_migration_id_kind"

    create_table :benchdog_migration_checks do |t|
      t.string :migration_id, null: false
      t.string :kind, null: false
      t.string :direction, null: false
      t.string :name, null: true
      t.bigint :rows_compared, null: false, default: 0
      t.bigint :mismatches, null: false, default: 0
      t.text :sample_keys, null: true
      t.datetime :ran_at, null: false
    end
    add_index :benchdog_migration_checks, [:migration_id, :kind, :direction], name: "idx_bdm_checks_migration_id_kind_direction"

    create_table :benchdog_migration_counters do |t|
      t.string :migration_id, null: false
      t.string :kind, null: false
      t.string :direction, null: false
      t.datetime :bucket_at, null: false
      t.bigint :compared, null: false, default: 0
      t.bigint :mismatches, null: false, default: 0
    end
    add_index :benchdog_migration_counters, [:migration_id, :kind, :direction, :bucket_at], name: "idx_bdm_counters_migration_id_kind_direction_bucket_at", unique: true

    create_table :benchdog_migration_writers do |t|
      t.string :migration_id, null: false
      t.string :service, null: false
      t.string :build, null: false
      t.boolean :dual_write_ready, null: false, default: false
      t.datetime :last_seen_at, null: false
    end
    add_index :benchdog_migration_writers, [:migration_id, :service, :build], name: "idx_bdm_writers_migration_id_service_build", unique: true

    create_table :benchdog_migration_events do |t|
      t.string :migration_id, null: false
      t.string :action, null: false
      t.string :from_phase, null: true
      t.string :to_phase, null: false
      t.string :from_status, null: true
      t.string :to_status, null: false
      t.string :actor_kind, null: false
      t.string :actor_id, null: false
      t.string :approved_by, null: true
      t.text :reason, null: true
      t.string :hash, null: false, limit: 64
      t.datetime :at, null: false
    end
    add_index :benchdog_migration_events, [:migration_id, :at], name: "idx_bdm_events_migration_id_at"

    create_table :benchdog_migration_tombstones do |t|
      t.string :migration_id, null: false
      t.string :key, null: false
      t.datetime :deleted_at, null: false
    end
    add_index :benchdog_migration_tombstones, [:migration_id, :key], name: "idx_bdm_tombstones_migration_id_key", unique: true
  end
end
