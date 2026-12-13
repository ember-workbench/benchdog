# Benchdog Migrate: move_email, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: 4da9aa4c28b384b2b03c5eea43f33c03697ab4712b268e156dd12a59318d703f
# It removes the old columns. There is no way back from it without a restore.
class BenchdogMoveEmailContract < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  def up
    # The ledger guard: this migration fails when the phase is not cleanup_merged.
    Benchdog::Migrate.guard!("move_email", phase: "cleanup_merged", plan_hash: "4da9aa4c28b384b2b03c5eea43f33c03697ab4712b268e156dd12a59318d703f")
    benchdog_safety_assured do
      remove_column :users, :email
    end
    Benchdog::Migrate.contracted!("move_email")
  end

  def down
    raise ActiveRecord::IrreversibleMigration, "Benchdog Migrate: move_email removed the old columns."
  end

  private

  # strong_migrations stops remove_column. The ledger guard is the check here.
  def benchdog_safety_assured(&block)
    respond_to?(:safety_assured) ? safety_assured(&block) : yield
  end
end
