-- Benchdog Migrate: sql_sqlite_rewrite_customers, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: dafbca4776d52fa183ade5141bfc0e6fb808a59e70bb59ef92a63cb5a12d3abd
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

CREATE TABLE "clients" (
  "id" bigint NOT NULL PRIMARY KEY,
  "display_name" varchar(255) NULL,
  "name_key" varchar(255) NULL
);
