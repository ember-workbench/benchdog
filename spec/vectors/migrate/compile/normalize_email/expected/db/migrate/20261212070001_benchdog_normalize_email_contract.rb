# Benchdog Migrate: normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: 994fe3568cef09e80ebc82d3c37b77992cc3ccaba3ebecad4db8cefc40a8e35e
# It removes the old columns. There is no way back from it without a restore.
class BenchdogNormalizeEmailContract < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  def up
    # The ledger guard: this migration fails when the phase is not cleanup_merged.
    Benchdog::Migrate.guard!("normalize_email", phase: "cleanup_merged", plan_hash: "994fe3568cef09e80ebc82d3c37b77992cc3ccaba3ebecad4db8cefc40a8e35e")
    add_check_constraint :users, "email_normalized IS NOT NULL", name: "bdm_normalize_email_email_normalized_not_null", validate: false
    validate_check_constraint :users, name: "bdm_normalize_email_email_normalized_not_null"
    change_column_null :users, :email_normalized, false
    remove_check_constraint :users, name: "bdm_normalize_email_email_normalized_not_null"
    benchdog_safety_assured do
      remove_column :users, :email
    end
    Benchdog::Migrate.contracted!("normalize_email")
  end

  def down
    raise ActiveRecord::IrreversibleMigration, "Benchdog Migrate: normalize_email removed the old columns."
  end

  private

  # strong_migrations stops remove_column. The ledger guard is the check here.
  def benchdog_safety_assured(&block)
    respond_to?(:safety_assured) ? safety_assured(&block) : yield
  end
end
