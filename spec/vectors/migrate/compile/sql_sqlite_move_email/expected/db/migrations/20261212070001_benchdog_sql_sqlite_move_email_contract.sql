-- Benchdog Migrate: sql_sqlite_move_email, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: 9cd1d89edbc35764f3beed5ad3bc816063ef321a53237d62d07841a1ac40c56c
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old columns. There is no way back from it without a restore.

DROP TABLE IF EXISTS "bdm_guard_sql_sqlite_move_email";
--> statement-breakpoint
CREATE TEMPORARY TABLE "bdm_guard_sql_sqlite_move_email" ("in_cleanup_merged_phase" integer NOT NULL CHECK ("in_cleanup_merged_phase" = 1));
--> statement-breakpoint
INSERT INTO "bdm_guard_sql_sqlite_move_email" ("in_cleanup_merged_phase") SELECT (SELECT 1 FROM "benchdog_migrations" WHERE "id" = 'sql_sqlite_move_email' AND "phase" = 'cleanup_merged' AND "status" = 'active' AND "plan_hash" = '9cd1d89edbc35764f3beed5ad3bc816063ef321a53237d62d07841a1ac40c56c');
--> statement-breakpoint
DROP TABLE "bdm_guard_sql_sqlite_move_email";
--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "email";
