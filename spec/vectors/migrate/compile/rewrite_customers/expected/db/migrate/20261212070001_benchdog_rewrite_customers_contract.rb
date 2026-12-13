# Benchdog Migrate: rewrite_customers, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: e9f6618d867df81496d58957861bb0e61cf791e9a3d07302d2938eaf7b6767b6
# It removes the old table. There is no way back from it without a restore.
class BenchdogRewriteCustomersContract < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  def up
    # The ledger guard: this migration fails when the phase is not cleanup_merged.
    Benchdog::Migrate.guard!("rewrite_customers", phase: "cleanup_merged", plan_hash: "e9f6618d867df81496d58957861bb0e61cf791e9a3d07302d2938eaf7b6767b6")
    add_check_constraint :clients, "display_name IS NOT NULL", name: "bdm_rewrite_customers_display_name_not_null", validate: false
    validate_check_constraint :clients, name: "bdm_rewrite_customers_display_name_not_null"
    change_column_null :clients, :display_name, false
    remove_check_constraint :clients, name: "bdm_rewrite_customers_display_name_not_null"
    benchdog_safety_assured do
      drop_table :customers
    end
    Benchdog::Migrate.contracted!("rewrite_customers")
  end

  def down
    raise ActiveRecord::IrreversibleMigration, "Benchdog Migrate: rewrite_customers removed the old table."
  end

  private

  # strong_migrations stops drop_table. The ledger guard is the check here.
  def benchdog_safety_assured(&block)
    respond_to?(:safety_assured) ? safety_assured(&block) : yield
  end
end
