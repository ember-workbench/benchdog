# Benchdog Migrate: rewrite_customers, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: e9f6618d867df81496d58957861bb0e61cf791e9a3d07302d2938eaf7b6767b6
# Do not edit it. Change the plan, then run `benchdog migrate compile` again.
class BenchdogRewriteCustomersExpand < ActiveRecord::Migration[7.1]
  def change
    create_table :clients, id: false do |t|
      t.bigint :id, null: false, primary_key: true
      t.column :display_name, :string, null: true
      t.column :name_key, :string, null: true
    end
  end
end
