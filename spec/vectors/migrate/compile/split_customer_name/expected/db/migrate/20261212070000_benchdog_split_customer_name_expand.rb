# Benchdog Migrate: split_customer_name, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: 563cd95f358f2bcea38dd66353daad0e28a5631b22145aa56a62cfddaee54787
# Do not edit it. Change the plan, then run `benchdog migrate compile` again.
class BenchdogSplitCustomerNameExpand < ActiveRecord::Migration[7.1]
  def change
    add_column :customers, :first_name, :text, null: true
    add_column :customers, :last_name, :text, null: true
  end
end
