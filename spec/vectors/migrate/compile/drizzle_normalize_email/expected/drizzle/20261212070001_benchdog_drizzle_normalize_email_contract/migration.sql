-- Benchdog Migrate: drizzle_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: 134f59da5b7f507dfb64b88e1f66450aa28a0d151b406d818a8744a939e1e055
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old columns. There is no way back from it without a restore.

DO $bdm$ BEGIN IF NOT EXISTS (SELECT 1 FROM "benchdog_migrations" WHERE "id" = 'drizzle_normalize_email' AND "phase" = 'cleanup_merged' AND "status" = 'active' AND "plan_hash" = '134f59da5b7f507dfb64b88e1f66450aa28a0d151b406d818a8744a939e1e055') THEN RAISE EXCEPTION 'Benchdog Migrate: drizzle_normalize_email is not in the cleanup_merged phase of this plan. Do not drop the old columns.'; END IF; END $bdm$;
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "bdm_drizzle_normalize_email_email_normalized_not_null" CHECK ("email_normalized" IS NOT NULL) NOT VALID;
--> statement-breakpoint
ALTER TABLE "users" VALIDATE CONSTRAINT "bdm_drizzle_normalize_email_email_normalized_not_null";
--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "email_normalized" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "bdm_drizzle_normalize_email_email_normalized_not_null";
--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "email";
