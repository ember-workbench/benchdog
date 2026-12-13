# Benchdog Migrate: trigger_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: 8dfa8b5cf9eb6f7b153a2c534297ef766d581e4cc41dd1763f74dda525b7b45f
# Do not edit it. Change the plan, then run `benchdog migrate compile` again.
class BenchdogTriggerNormalizeEmailExpand < ActiveRecord::Migration[7.1]
  def change
    add_column :users, :email_normalized, :string, null: true, limit: 320
    # The sync triggers: they keep the two sides equal for each write.
    reversible do |dir|
      dir.up do
        execute <<~'SQL'
          CREATE OR REPLACE FUNCTION "bdm_trigger_normalize_email_sync"() RETURNS trigger AS $bdm$ BEGIN IF TG_OP = 'INSERT' THEN IF ("new"."email" IS NOT NULL) AND ("new"."email_normalized" IS NULL) THEN "new"."email_normalized" := lower(trim("new"."email")); ELSIF ("new"."email_normalized" IS NOT NULL) AND ("new"."email" IS NULL) THEN "new"."email" := "new"."email_normalized"; END IF; ELSIF (("new"."email" IS DISTINCT FROM "old"."email")) AND (NOT (("new"."email_normalized" IS DISTINCT FROM "old"."email_normalized"))) AND (("new"."email" IS DISTINCT FROM "new"."email_normalized")) THEN "new"."email_normalized" := lower(trim("new"."email")); ELSIF (("new"."email_normalized" IS DISTINCT FROM "old"."email_normalized")) AND (NOT (("new"."email" IS DISTINCT FROM "old"."email"))) AND (("new"."email_normalized" IS DISTINCT FROM lower(trim("new"."email")))) THEN "new"."email" := "new"."email_normalized"; END IF; RETURN NEW; END $bdm$ LANGUAGE plpgsql
        SQL
        execute <<~'SQL'
          CREATE TRIGGER "bdm_trigger_normalize_email_sync" BEFORE INSERT OR UPDATE ON "users" FOR EACH ROW EXECUTE FUNCTION "bdm_trigger_normalize_email_sync"()
        SQL
      end
      dir.down do
        execute <<~'SQL'
          DROP TRIGGER IF EXISTS "bdm_trigger_normalize_email_sync" ON "users"
        SQL
        execute <<~'SQL'
          DROP FUNCTION IF EXISTS "bdm_trigger_normalize_email_sync"()
        SQL
      end
    end
  end
end
