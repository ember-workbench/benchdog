-- Benchdog Migrate: sql_mysql_move_email, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: 0e7ad0d16c84f8303e987a29faba45ff41628bf58699ff76a65bf91799a18339
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old columns. There is no way back from it without a restore.

DROP TEMPORARY TABLE IF EXISTS `bdm_guard_sql_mysql_move_email`;
--> statement-breakpoint
CREATE TEMPORARY TABLE `bdm_guard_sql_mysql_move_email` (`in_cleanup_merged_phase` integer NOT NULL CHECK (`in_cleanup_merged_phase` = 1));
--> statement-breakpoint
INSERT INTO `bdm_guard_sql_mysql_move_email` (`in_cleanup_merged_phase`) SELECT (SELECT 1 FROM `benchdog_migrations` WHERE `id` = 'sql_mysql_move_email' AND `phase` = 'cleanup_merged' AND `status` = 'active' AND `plan_hash` = '0e7ad0d16c84f8303e987a29faba45ff41628bf58699ff76a65bf91799a18339');
--> statement-breakpoint
DROP TABLE `bdm_guard_sql_mysql_move_email`;
--> statement-breakpoint
ALTER TABLE `users` DROP COLUMN `email`;
