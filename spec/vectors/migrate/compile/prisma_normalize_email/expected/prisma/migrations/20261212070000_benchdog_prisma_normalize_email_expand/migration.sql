-- Benchdog Migrate: prisma_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: 88eabc5cf970a90ec92e32e64b7c50e2267dc718a61625c15e77b1beaca7304e
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

ALTER TABLE "users" ADD COLUMN "email_normalized" varchar(320) NULL;

CREATE OR REPLACE FUNCTION "bdm_prisma_normalize_email_sync"() RETURNS trigger AS $bdm$ BEGIN IF TG_OP = 'INSERT' THEN IF ("new"."email" IS NOT NULL) AND ("new"."email_normalized" IS NULL) THEN "new"."email_normalized" := lower(trim("new"."email")); ELSIF ("new"."email_normalized" IS NOT NULL) AND ("new"."email" IS NULL) THEN "new"."email" := "new"."email_normalized"; END IF; ELSIF (("new"."email" IS DISTINCT FROM "old"."email")) AND (NOT (("new"."email_normalized" IS DISTINCT FROM "old"."email_normalized"))) AND (("new"."email" IS DISTINCT FROM "new"."email_normalized")) THEN "new"."email_normalized" := lower(trim("new"."email")); ELSIF (("new"."email_normalized" IS DISTINCT FROM "old"."email_normalized")) AND (NOT (("new"."email" IS DISTINCT FROM "old"."email"))) AND (("new"."email_normalized" IS DISTINCT FROM lower(trim("new"."email")))) THEN "new"."email" := "new"."email_normalized"; END IF; RETURN NEW; END $bdm$ LANGUAGE plpgsql;

CREATE TRIGGER "bdm_prisma_normalize_email_sync" BEFORE INSERT OR UPDATE ON "users" FOR EACH ROW EXECUTE FUNCTION "bdm_prisma_normalize_email_sync"();
