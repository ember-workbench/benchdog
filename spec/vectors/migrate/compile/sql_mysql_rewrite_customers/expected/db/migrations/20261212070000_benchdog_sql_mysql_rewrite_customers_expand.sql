-- Benchdog Migrate: sql_mysql_rewrite_customers, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: e4177398ddfc24c6e5a34ab8bd1de69f98401d0e281e52dbab833fe194f70c7f
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

CREATE TABLE `clients` (
  `id` bigint NOT NULL PRIMARY KEY,
  `display_name` varchar(255) NULL,
  `name_key` varchar(255) NULL
);
