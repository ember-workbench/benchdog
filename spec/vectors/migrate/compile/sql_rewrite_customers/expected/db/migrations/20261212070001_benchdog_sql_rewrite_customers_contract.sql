-- Benchdog Migrate: sql_rewrite_customers, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: 01b26f812087ca896e3ee60d17a1295ce49a5c8ec3ad0f2512b71c81e2c29b06
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old table. There is no way back from it without a restore.

DO $bdm$ BEGIN IF NOT EXISTS (SELECT 1 FROM "benchdog_migrations" WHERE "id" = 'sql_rewrite_customers' AND "phase" = 'cleanup_merged' AND "status" = 'active' AND "plan_hash" = '01b26f812087ca896e3ee60d17a1295ce49a5c8ec3ad0f2512b71c81e2c29b06') THEN RAISE EXCEPTION 'Benchdog Migrate: sql_rewrite_customers is not in the cleanup_merged phase of this plan. Do not drop the old columns.'; END IF; END $bdm$;
--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "bdm_sql_rewrite_customers_display_name_not_null" CHECK ("display_name" IS NOT NULL) NOT VALID;
--> statement-breakpoint
ALTER TABLE "clients" VALIDATE CONSTRAINT "bdm_sql_rewrite_customers_display_name_not_null";
--> statement-breakpoint
ALTER TABLE "clients" ALTER COLUMN "display_name" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "clients" DROP CONSTRAINT "bdm_sql_rewrite_customers_display_name_not_null";
--> statement-breakpoint
DROP TABLE "customers";
