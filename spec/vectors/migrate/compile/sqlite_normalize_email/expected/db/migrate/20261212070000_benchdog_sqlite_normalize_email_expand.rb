# Benchdog Migrate: sqlite_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: c8c3650660db8561cfa3f18c70a4e83a31c5215c2420af29628466baa6b0fe67
# Do not edit it. Change the plan, then run `benchdog migrate compile` again.
class BenchdogSqliteNormalizeEmailExpand < ActiveRecord::Migration[7.1]
  def change
    add_column :users, :email_normalized, :string, null: true, limit: 320
    # The sync triggers: they keep the two sides equal for each write.
    reversible do |dir|
      dir.up do
        execute <<~'SQL'
          CREATE TRIGGER "bdm_sqlite_normalize_email_ins_fwd" AFTER INSERT ON "users" FOR EACH ROW WHEN ("new"."email" IS NOT NULL) AND ("new"."email_normalized" IS NULL) BEGIN UPDATE "users" SET "email_normalized" = lower(trim("email")) WHERE "id" = "new"."id"; END
        SQL
        execute <<~'SQL'
          CREATE TRIGGER "bdm_sqlite_normalize_email_ins_rev" AFTER INSERT ON "users" FOR EACH ROW WHEN ("new"."email_normalized" IS NOT NULL) AND ("new"."email" IS NULL) BEGIN UPDATE "users" SET "email" = "email_normalized" WHERE "id" = "new"."id"; END
        SQL
        execute <<~'SQL'
          CREATE TRIGGER "bdm_sqlite_normalize_email_upd_fwd" AFTER UPDATE ON "users" FOR EACH ROW WHEN (("new"."email" IS NOT "old"."email")) AND (NOT (("new"."email_normalized" IS NOT "old"."email_normalized"))) AND (("new"."email" IS NOT "new"."email_normalized")) BEGIN UPDATE "users" SET "email_normalized" = lower(trim("email")) WHERE "id" = "new"."id"; END
        SQL
        execute <<~'SQL'
          CREATE TRIGGER "bdm_sqlite_normalize_email_upd_rev" AFTER UPDATE ON "users" FOR EACH ROW WHEN (("new"."email_normalized" IS NOT "old"."email_normalized")) AND (NOT (("new"."email" IS NOT "old"."email"))) AND (("new"."email_normalized" IS NOT lower(trim("new"."email")))) BEGIN UPDATE "users" SET "email" = "email_normalized" WHERE "id" = "new"."id"; END
        SQL
      end
      dir.down do
        execute <<~'SQL'
          DROP TRIGGER IF EXISTS "bdm_sqlite_normalize_email_ins_fwd"
        SQL
        execute <<~'SQL'
          DROP TRIGGER IF EXISTS "bdm_sqlite_normalize_email_ins_rev"
        SQL
        execute <<~'SQL'
          DROP TRIGGER IF EXISTS "bdm_sqlite_normalize_email_upd_fwd"
        SQL
        execute <<~'SQL'
          DROP TRIGGER IF EXISTS "bdm_sqlite_normalize_email_upd_rev"
        SQL
      end
    end
  end
end
