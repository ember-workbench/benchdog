-- Benchdog Migrate: sql_sqlite_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: 2366ae8f0a687cf019c7438b47b044930607fee9f80acca1d7f55568ccf8e1ad
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old columns. There is no way back from it without a restore.

DROP TABLE IF EXISTS "bdm_guard_sql_sqlite_normalize_email";
--> statement-breakpoint
CREATE TEMPORARY TABLE "bdm_guard_sql_sqlite_normalize_email" ("in_cleanup_merged_phase" integer NOT NULL CHECK ("in_cleanup_merged_phase" = 1));
--> statement-breakpoint
INSERT INTO "bdm_guard_sql_sqlite_normalize_email" ("in_cleanup_merged_phase") SELECT (SELECT 1 FROM "benchdog_migrations" WHERE "id" = 'sql_sqlite_normalize_email' AND "phase" = 'cleanup_merged' AND "status" = 'active' AND "plan_hash" = '2366ae8f0a687cf019c7438b47b044930607fee9f80acca1d7f55568ccf8e1ad');
--> statement-breakpoint
DROP TABLE "bdm_guard_sql_sqlite_normalize_email";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bdm_sql_sqlite_normalize_email_ins_fwd";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bdm_sql_sqlite_normalize_email_ins_rev";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bdm_sql_sqlite_normalize_email_upd_fwd";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bdm_sql_sqlite_normalize_email_upd_rev";
--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "email";
