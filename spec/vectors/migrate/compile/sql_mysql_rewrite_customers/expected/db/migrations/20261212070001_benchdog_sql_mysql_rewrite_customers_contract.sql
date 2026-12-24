-- Benchdog Migrate: sql_mysql_rewrite_customers, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: e4177398ddfc24c6e5a34ab8bd1de69f98401d0e281e52dbab833fe194f70c7f
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old table. There is no way back from it without a restore.

DROP TEMPORARY TABLE IF EXISTS `bdm_guard_sql_mysql_rewrite_customers`;
--> statement-breakpoint
CREATE TEMPORARY TABLE `bdm_guard_sql_mysql_rewrite_customers` (`in_cleanup_merged_phase` integer NOT NULL CHECK (`in_cleanup_merged_phase` = 1));
--> statement-breakpoint
INSERT INTO `bdm_guard_sql_mysql_rewrite_customers` (`in_cleanup_merged_phase`) SELECT (SELECT 1 FROM `benchdog_migrations` WHERE `id` = 'sql_mysql_rewrite_customers' AND `phase` = 'cleanup_merged' AND `status` = 'active' AND `plan_hash` = 'e4177398ddfc24c6e5a34ab8bd1de69f98401d0e281e52dbab833fe194f70c7f');
--> statement-breakpoint
DROP TABLE `bdm_guard_sql_mysql_rewrite_customers`;
--> statement-breakpoint
ALTER TABLE `clients` MODIFY `display_name` varchar(255) NOT NULL;
--> statement-breakpoint
DROP TABLE `customers`;
