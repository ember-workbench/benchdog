-- Benchdog Migrate: sql_rewrite_customers, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: 01b26f812087ca896e3ee60d17a1295ce49a5c8ec3ad0f2512b71c81e2c29b06
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

CREATE TABLE "clients" (
  "id" bigint NOT NULL PRIMARY KEY,
  "display_name" varchar(255) NULL,
  "name_key" varchar(255) NULL
);
