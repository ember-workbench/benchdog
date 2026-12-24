-- Benchdog Migrate: sql_sqlite_rewrite_customers, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: dafbca4776d52fa183ade5141bfc0e6fb808a59e70bb59ef92a63cb5a12d3abd
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old table. There is no way back from it without a restore.

DROP TABLE IF EXISTS "bdm_guard_sql_sqlite_rewrite_customers";
--> statement-breakpoint
CREATE TEMPORARY TABLE "bdm_guard_sql_sqlite_rewrite_customers" ("in_cleanup_merged_phase" integer NOT NULL CHECK ("in_cleanup_merged_phase" = 1));
--> statement-breakpoint
INSERT INTO "bdm_guard_sql_sqlite_rewrite_customers" ("in_cleanup_merged_phase") SELECT (SELECT 1 FROM "benchdog_migrations" WHERE "id" = 'sql_sqlite_rewrite_customers' AND "phase" = 'cleanup_merged' AND "status" = 'active' AND "plan_hash" = 'dafbca4776d52fa183ade5141bfc0e6fb808a59e70bb59ef92a63cb5a12d3abd');
--> statement-breakpoint
DROP TABLE "bdm_guard_sql_sqlite_rewrite_customers";
--> statement-breakpoint
DROP TABLE "customers";
