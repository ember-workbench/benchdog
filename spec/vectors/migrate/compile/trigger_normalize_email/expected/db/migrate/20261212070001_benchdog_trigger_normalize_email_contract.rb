# Benchdog Migrate: trigger_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: 8dfa8b5cf9eb6f7b153a2c534297ef766d581e4cc41dd1763f74dda525b7b45f
# It removes the old columns. There is no way back from it without a restore.
class BenchdogTriggerNormalizeEmailContract < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  def up
    # The ledger guard: this migration fails when the phase is not cleanup_merged.
    Benchdog::Migrate.guard!("trigger_normalize_email", phase: "cleanup_merged", plan_hash: "8dfa8b5cf9eb6f7b153a2c534297ef766d581e4cc41dd1763f74dda525b7b45f")
    # The sync triggers go before the old columns go.
    execute <<~'SQL'
      DROP TRIGGER IF EXISTS "bdm_trigger_normalize_email_sync" ON "users"
    SQL
    execute <<~'SQL'
      DROP FUNCTION IF EXISTS "bdm_trigger_normalize_email_sync"()
    SQL
    add_check_constraint :users, "email_normalized IS NOT NULL", name: "bdm_trigger_normalize_email_email_normalized_not_null", validate: false
    validate_check_constraint :users, name: "bdm_trigger_normalize_email_email_normalized_not_null"
    change_column_null :users, :email_normalized, false
    remove_check_constraint :users, name: "bdm_trigger_normalize_email_email_normalized_not_null"
    benchdog_safety_assured do
      remove_column :users, :email
    end
    Benchdog::Migrate.contracted!("trigger_normalize_email")
  end

  def down
    raise ActiveRecord::IrreversibleMigration, "Benchdog Migrate: trigger_normalize_email removed the old columns."
  end

  private

  # strong_migrations stops remove_column. The ledger guard is the check here.
  def benchdog_safety_assured(&block)
    respond_to?(:safety_assured) ? safety_assured(&block) : yield
  end
end
