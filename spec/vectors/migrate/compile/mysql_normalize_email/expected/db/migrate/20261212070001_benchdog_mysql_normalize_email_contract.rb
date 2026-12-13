# Benchdog Migrate: mysql_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: 401551cace3c4ecef148ccdfb2045b0912a89b4ce7a76e2bcb48b62eb9b391f3
# It removes the old columns. There is no way back from it without a restore.
class BenchdogMysqlNormalizeEmailContract < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  def up
    # The ledger guard: this migration fails when the phase is not cleanup_merged.
    Benchdog::Migrate.guard!("mysql_normalize_email", phase: "cleanup_merged", plan_hash: "401551cace3c4ecef148ccdfb2045b0912a89b4ce7a76e2bcb48b62eb9b391f3")
    # The sync triggers go before the old columns go.
    execute <<~'SQL'
      DROP TRIGGER IF EXISTS `bdm_mysql_normalize_email_ins`
    SQL
    execute <<~'SQL'
      DROP TRIGGER IF EXISTS `bdm_mysql_normalize_email_upd`
    SQL
    change_column_null :users, :email_normalized, false
    benchdog_safety_assured do
      remove_column :users, :email
    end
    Benchdog::Migrate.contracted!("mysql_normalize_email")
  end

  def down
    raise ActiveRecord::IrreversibleMigration, "Benchdog Migrate: mysql_normalize_email removed the old columns."
  end

  private

  # strong_migrations stops remove_column. The ledger guard is the check here.
  def benchdog_safety_assured(&block)
    respond_to?(:safety_assured) ? safety_assured(&block) : yield
  end
end
