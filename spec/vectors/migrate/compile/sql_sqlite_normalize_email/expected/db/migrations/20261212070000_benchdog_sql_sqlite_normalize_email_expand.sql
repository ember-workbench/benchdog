-- Benchdog Migrate: sql_sqlite_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: 2366ae8f0a687cf019c7438b47b044930607fee9f80acca1d7f55568ccf8e1ad
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

ALTER TABLE "users" ADD COLUMN "email_normalized" varchar(320) NULL;
--> statement-breakpoint
CREATE TRIGGER "bdm_sql_sqlite_normalize_email_ins_fwd" AFTER INSERT ON "users" FOR EACH ROW WHEN ("new"."email" IS NOT NULL) AND ("new"."email_normalized" IS NULL) BEGIN UPDATE "users" SET "email_normalized" = lower(trim("email")) WHERE "id" = "new"."id"; END;
--> statement-breakpoint
CREATE TRIGGER "bdm_sql_sqlite_normalize_email_ins_rev" AFTER INSERT ON "users" FOR EACH ROW WHEN ("new"."email_normalized" IS NOT NULL) AND ("new"."email" IS NULL) BEGIN UPDATE "users" SET "email" = "email_normalized" WHERE "id" = "new"."id"; END;
--> statement-breakpoint
CREATE TRIGGER "bdm_sql_sqlite_normalize_email_upd_fwd" AFTER UPDATE ON "users" FOR EACH ROW WHEN (("new"."email" IS NOT "old"."email")) AND (NOT (("new"."email_normalized" IS NOT "old"."email_normalized"))) AND (("new"."email" IS NOT "new"."email_normalized")) BEGIN UPDATE "users" SET "email_normalized" = lower(trim("email")) WHERE "id" = "new"."id"; END;
--> statement-breakpoint
CREATE TRIGGER "bdm_sql_sqlite_normalize_email_upd_rev" AFTER UPDATE ON "users" FOR EACH ROW WHEN (("new"."email_normalized" IS NOT "old"."email_normalized")) AND (NOT (("new"."email" IS NOT "old"."email"))) AND (("new"."email_normalized" IS NOT lower(trim("new"."email")))) BEGIN UPDATE "users" SET "email" = "email_normalized" WHERE "id" = "new"."id"; END;
