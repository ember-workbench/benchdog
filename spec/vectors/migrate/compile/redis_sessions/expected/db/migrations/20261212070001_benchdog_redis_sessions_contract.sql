-- Benchdog Migrate: redis_sessions, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: e43aae4a74aaee889704886e6af61ba3c7c3327a4a05025f7b485d96f916228e
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old columns. There is no way back from it without a restore.

DO $bdm$ BEGIN IF NOT EXISTS (SELECT 1 FROM "benchdog_migrations" WHERE "id" = 'redis_sessions' AND "phase" = 'cleanup_merged' AND "status" = 'active' AND "plan_hash" = 'e43aae4a74aaee889704886e6af61ba3c7c3327a4a05025f7b485d96f916228e') THEN RAISE EXCEPTION 'Benchdog Migrate: redis_sessions is not in the cleanup_merged phase of this plan. Do not drop the old columns.'; END IF; END $bdm$;
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "bdm_redis_sessions_user_id_not_null" CHECK ("user_id" IS NOT NULL) NOT VALID;
--> statement-breakpoint
ALTER TABLE "sessions" VALIDATE CONSTRAINT "bdm_redis_sessions_user_id_not_null";
--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "user_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "bdm_redis_sessions_user_id_not_null";
--> statement-breakpoint
DROP TABLE "bdm_outbox_redis_sessions";
