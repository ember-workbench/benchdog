# Benchdog Migrate: sqlite_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: c8c3650660db8561cfa3f18c70a4e83a31c5215c2420af29628466baa6b0fe67
# It removes the old columns. There is no way back from it without a restore.
class BenchdogSqliteNormalizeEmailContract < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  def up
    # The ledger guard: this migration fails when the phase is not cleanup_merged.
    Benchdog::Migrate.guard!("sqlite_normalize_email", phase: "cleanup_merged", plan_hash: "c8c3650660db8561cfa3f18c70a4e83a31c5215c2420af29628466baa6b0fe67")
    # The sync triggers go before the old columns go.
    execute <<~'SQL'
      DROP TRIGGER IF EXISTS "bdm_sqlite_normalize_email_ins_fwd"
    SQL
    execute <<~'SQL'
      DROP TRIGGER IF EXISTS "bdm_sqlite_normalize_email_ins_rev"
    SQL
    execute <<~'SQL'
      DROP TRIGGER IF EXISTS "bdm_sqlite_normalize_email_upd_fwd"
    SQL
    execute <<~'SQL'
      DROP TRIGGER IF EXISTS "bdm_sqlite_normalize_email_upd_rev"
    SQL
    change_column_null :users, :email_normalized, false
    benchdog_safety_assured do
      remove_column :users, :email
    end
    Benchdog::Migrate.contracted!("sqlite_normalize_email")
  end

  def down
    raise ActiveRecord::IrreversibleMigration, "Benchdog Migrate: sqlite_normalize_email removed the old columns."
  end

  private

  # strong_migrations stops remove_column. The ledger guard is the check here.
  def benchdog_safety_assured(&block)
    respond_to?(:safety_assured) ? safety_assured(&block) : yield
  end
end
