-- Benchdog Migrate: drizzle_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: 134f59da5b7f507dfb64b88e1f66450aa28a0d151b406d818a8744a939e1e055
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

ALTER TABLE "users" ADD COLUMN "email_normalized" varchar(320) NULL;
