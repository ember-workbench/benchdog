-- Benchdog Migrate: redis_sqlite_sessions, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: 89b2fc817f77c836e0068720b7e9350e94f686ddd17e1bba9f3df3d40d67b47b
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old columns. There is no way back from it without a restore.

DROP TABLE IF EXISTS "bdm_guard_redis_sqlite_sessions";
--> statement-breakpoint
CREATE TEMPORARY TABLE "bdm_guard_redis_sqlite_sessions" ("in_cleanup_merged_phase" integer NOT NULL CHECK ("in_cleanup_merged_phase" = 1));
--> statement-breakpoint
INSERT INTO "bdm_guard_redis_sqlite_sessions" ("in_cleanup_merged_phase") SELECT (SELECT 1 FROM "benchdog_migrations" WHERE "id" = 'redis_sqlite_sessions' AND "phase" = 'cleanup_merged' AND "status" = 'active' AND "plan_hash" = '89b2fc817f77c836e0068720b7e9350e94f686ddd17e1bba9f3df3d40d67b47b');
--> statement-breakpoint
DROP TABLE "bdm_guard_redis_sqlite_sessions";
--> statement-breakpoint
DROP TABLE "bdm_outbox_redis_sqlite_sessions";
