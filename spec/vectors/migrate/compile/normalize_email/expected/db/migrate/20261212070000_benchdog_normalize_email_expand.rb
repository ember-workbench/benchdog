# Benchdog Migrate: normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: 994fe3568cef09e80ebc82d3c37b77992cc3ccaba3ebecad4db8cefc40a8e35e
# Do not edit it. Change the plan, then run `benchdog migrate compile` again.
class BenchdogNormalizeEmailExpand < ActiveRecord::Migration[7.1]
  def change
    add_column :users, :email_normalized, :string, null: true, limit: 320
  end
end
