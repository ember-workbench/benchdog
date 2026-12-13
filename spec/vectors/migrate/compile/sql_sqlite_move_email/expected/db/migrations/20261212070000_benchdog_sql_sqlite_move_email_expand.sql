-- Benchdog Migrate: sql_sqlite_move_email, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: 9cd1d89edbc35764f3beed5ad3bc816063ef321a53237d62d07841a1ac40c56c
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

ALTER TABLE "profiles" ADD COLUMN "email" varchar(320) NULL;
