-- Benchdog Migrate: redis_sessions, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: e43aae4a74aaee889704886e6af61ba3c7c3327a4a05025f7b485d96f916228e
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

CREATE TABLE "sessions" (
  "id" varchar(255) NOT NULL PRIMARY KEY,
  "user_id" varchar(255) NULL,
  "data" text NULL,
  "seen_at" varchar(255) NULL
);
--> statement-breakpoint
CREATE TABLE "bdm_outbox_redis_sessions" (
  "id" bigserial PRIMARY KEY,
  "key" varchar(255) NOT NULL,
  "op" varchar(16) NOT NULL,
  "created_at" timestamp(6) NOT NULL,
  "done_at" timestamp(6) NULL
);
