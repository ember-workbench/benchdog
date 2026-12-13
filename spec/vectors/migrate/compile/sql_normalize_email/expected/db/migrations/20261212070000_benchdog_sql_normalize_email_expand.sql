-- Benchdog Migrate: sql_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: b1735f931d199796a3169becfe3a769392e608ad434ae4a35a003e002f9e71c1
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

ALTER TABLE "users" ADD COLUMN "email_normalized" varchar(320) NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "bdm_sql_normalize_email_sync"() RETURNS trigger AS $bdm$ BEGIN IF TG_OP = 'INSERT' THEN IF ("new"."email" IS NOT NULL) AND ("new"."email_normalized" IS NULL) THEN "new"."email_normalized" := lower(trim("new"."email")); ELSIF ("new"."email_normalized" IS NOT NULL) AND ("new"."email" IS NULL) THEN "new"."email" := "new"."email_normalized"; END IF; ELSIF (("new"."email" IS DISTINCT FROM "old"."email")) AND (NOT (("new"."email_normalized" IS DISTINCT FROM "old"."email_normalized"))) AND (("new"."email" IS DISTINCT FROM "new"."email_normalized")) THEN "new"."email_normalized" := lower(trim("new"."email")); ELSIF (("new"."email_normalized" IS DISTINCT FROM "old"."email_normalized")) AND (NOT (("new"."email" IS DISTINCT FROM "old"."email"))) AND (("new"."email_normalized" IS DISTINCT FROM lower(trim("new"."email")))) THEN "new"."email" := "new"."email_normalized"; END IF; RETURN NEW; END $bdm$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "bdm_sql_normalize_email_sync" BEFORE INSERT OR UPDATE ON "users" FOR EACH ROW EXECUTE FUNCTION "bdm_sql_normalize_email_sync"();
