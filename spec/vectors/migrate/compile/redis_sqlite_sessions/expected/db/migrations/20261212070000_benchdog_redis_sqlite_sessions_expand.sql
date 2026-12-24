-- Benchdog Migrate: redis_sqlite_sessions, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: 89b2fc817f77c836e0068720b7e9350e94f686ddd17e1bba9f3df3d40d67b47b
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

CREATE TABLE "sessions" (
  "id" varchar(255) NOT NULL PRIMARY KEY,
  "user_id" varchar(255) NULL,
  "data" text NULL,
  "seen_at" varchar(255) NULL
);
--> statement-breakpoint
CREATE TABLE "bdm_outbox_redis_sqlite_sessions" (
  "id" integer PRIMARY KEY AUTOINCREMENT,
  "key" varchar(255) NOT NULL,
  "op" varchar(16) NOT NULL,
  "created_at" datetime(6) NOT NULL,
  "done_at" datetime(6) NULL
);
