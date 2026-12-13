-- Benchdog Migrate: sql_mysql_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
-- benchdog:phase post
-- Plan hash: cc8564bb38494aa010773e303c4296d00478c056cb46de18048600dfa6376c68
-- It starts with the ledger guard: it fails when the phase is not cleanup_merged.
-- It removes the old columns. There is no way back from it without a restore.

DROP TEMPORARY TABLE IF EXISTS `bdm_guard_sql_mysql_normalize_email`;
--> statement-breakpoint
CREATE TEMPORARY TABLE `bdm_guard_sql_mysql_normalize_email` (`in_cleanup_merged_phase` integer NOT NULL CHECK (`in_cleanup_merged_phase` = 1));
--> statement-breakpoint
INSERT INTO `bdm_guard_sql_mysql_normalize_email` (`in_cleanup_merged_phase`) SELECT (SELECT 1 FROM `benchdog_migrations` WHERE `id` = 'sql_mysql_normalize_email' AND `phase` = 'cleanup_merged' AND `status` = 'active' AND `plan_hash` = 'cc8564bb38494aa010773e303c4296d00478c056cb46de18048600dfa6376c68');
--> statement-breakpoint
DROP TABLE `bdm_guard_sql_mysql_normalize_email`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `bdm_sql_mysql_normalize_email_ins`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `bdm_sql_mysql_normalize_email_upd`;
--> statement-breakpoint
ALTER TABLE `users` MODIFY `email_normalized` varchar(320) NOT NULL;
--> statement-breakpoint
ALTER TABLE `users` DROP COLUMN `email`;
