-- Benchdog Migrate: prisma_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: 88eabc5cf970a90ec92e32e64b7c50e2267dc718a61625c15e77b1beaca7304e
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old columns. There is no way back from it without a restore.

DO $bdm$ BEGIN IF NOT EXISTS (SELECT 1 FROM "benchdog_migrations" WHERE "id" = 'prisma_normalize_email' AND "phase" = 'cleanup_merged' AND "status" = 'active' AND "plan_hash" = '88eabc5cf970a90ec92e32e64b7c50e2267dc718a61625c15e77b1beaca7304e') THEN RAISE EXCEPTION 'Benchdog Migrate: prisma_normalize_email is not in the cleanup_merged phase of this plan. Do not drop the old columns.'; END IF; END $bdm$;

DROP TRIGGER IF EXISTS "bdm_prisma_normalize_email_sync" ON "users";

DROP FUNCTION IF EXISTS "bdm_prisma_normalize_email_sync"();

ALTER TABLE "users" ADD CONSTRAINT "bdm_prisma_normalize_email_email_normalized_not_null" CHECK ("email_normalized" IS NOT NULL) NOT VALID;

ALTER TABLE "users" VALIDATE CONSTRAINT "bdm_prisma_normalize_email_email_normalized_not_null";

ALTER TABLE "users" ALTER COLUMN "email_normalized" SET NOT NULL;

ALTER TABLE "users" DROP CONSTRAINT "bdm_prisma_normalize_email_email_normalized_not_null";

ALTER TABLE "users" DROP COLUMN "email";
