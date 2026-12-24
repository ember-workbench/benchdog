# Benchdog Migrate: move_email, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: 4da9aa4c28b384b2b03c5eea43f33c03697ab4712b268e156dd12a59318d703f
# Do not edit it. Change the plan, then run `benchdog migrate compile` again.
class BenchdogMoveEmailExpand < ActiveRecord::Migration[7.1]
  def change
    add_column :profiles, :email, :string, null: true, limit: 320
  end
end
