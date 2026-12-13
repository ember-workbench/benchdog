# Benchdog Migrate: split_customer_name, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: 563cd95f358f2bcea38dd66353daad0e28a5631b22145aa56a62cfddaee54787
# It removes the old columns. There is no way back from it without a restore.
class BenchdogSplitCustomerNameContract < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  def up
    # The ledger guard: this migration fails when the phase is not cleanup_merged.
    Benchdog::Migrate.guard!("split_customer_name", phase: "cleanup_merged", plan_hash: "563cd95f358f2bcea38dd66353daad0e28a5631b22145aa56a62cfddaee54787")
    benchdog_safety_assured do
      remove_column :customers, :name
    end
    Benchdog::Migrate.contracted!("split_customer_name")
  end

  def down
    raise ActiveRecord::IrreversibleMigration, "Benchdog Migrate: split_customer_name removed the old columns."
  end

  private

  # strong_migrations stops remove_column. The ledger guard is the check here.
  def benchdog_safety_assured(&block)
    respond_to?(:safety_assured) ? safety_assured(&block) : yield
  end
end
