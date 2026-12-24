-- Benchdog Migrate: sql_mysql_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: cc8564bb38494aa010773e303c4296d00478c056cb46de18048600dfa6376c68
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

ALTER TABLE `users` ADD COLUMN `email_normalized` varchar(320) NULL;
--> statement-breakpoint
CREATE TRIGGER `bdm_sql_mysql_normalize_email_ins` BEFORE INSERT ON `users` FOR EACH ROW BEGIN IF (`new`.`email` IS NOT NULL) AND (`new`.`email_normalized` IS NULL) THEN SET `new`.`email_normalized` = lower(trim(`new`.`email`)); ELSEIF (`new`.`email_normalized` IS NOT NULL) AND (`new`.`email` IS NULL) THEN SET `new`.`email` = `new`.`email_normalized`; END IF; END;
--> statement-breakpoint
CREATE TRIGGER `bdm_sql_mysql_normalize_email_upd` BEFORE UPDATE ON `users` FOR EACH ROW BEGIN IF ((NOT (`new`.`email` <=> `old`.`email`))) AND (NOT ((NOT (`new`.`email_normalized` <=> `old`.`email_normalized`)))) AND ((NOT (`new`.`email` <=> `new`.`email_normalized`))) THEN SET `new`.`email_normalized` = lower(trim(`new`.`email`)); ELSEIF ((NOT (`new`.`email_normalized` <=> `old`.`email_normalized`))) AND (NOT ((NOT (`new`.`email` <=> `old`.`email`)))) AND ((NOT (`new`.`email_normalized` <=> lower(trim(`new`.`email`))))) THEN SET `new`.`email` = `new`.`email_normalized`; END IF; END;
