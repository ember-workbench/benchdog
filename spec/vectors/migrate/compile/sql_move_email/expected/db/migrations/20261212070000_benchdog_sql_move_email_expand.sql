-- Benchdog Migrate: sql_move_email, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: ae60e2a1df47e0af75e435875bf1347f1e33eeaa32feab835f31c7e27006953a
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

ALTER TABLE "profiles" ADD COLUMN "email" varchar(320) NULL;
