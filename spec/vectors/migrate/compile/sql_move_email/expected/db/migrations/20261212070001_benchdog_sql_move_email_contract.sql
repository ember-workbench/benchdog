-- Benchdog Migrate: sql_move_email, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: ae60e2a1df47e0af75e435875bf1347f1e33eeaa32feab835f31c7e27006953a
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old columns. There is no way back from it without a restore.

DO $bdm$ BEGIN IF NOT EXISTS (SELECT 1 FROM "benchdog_migrations" WHERE "id" = 'sql_move_email' AND "phase" = 'cleanup_merged' AND "status" = 'active' AND "plan_hash" = 'ae60e2a1df47e0af75e435875bf1347f1e33eeaa32feab835f31c7e27006953a') THEN RAISE EXCEPTION 'Benchdog Migrate: sql_move_email is not in the cleanup_merged phase of this plan. Do not drop the old columns.'; END IF; END $bdm$;
--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "email";
