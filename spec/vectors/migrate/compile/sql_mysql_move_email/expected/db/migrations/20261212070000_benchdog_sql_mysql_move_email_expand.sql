-- Benchdog Migrate: sql_mysql_move_email, expand (pre-deploy). Benchdog wrote this file from the plan.
-- Plan hash: 0e7ad0d16c84f8303e987a29faba45ff41628bf58699ff76a65bf91799a18339
-- Do not edit it. Change the plan, then run `benchdog migrate compile` again.

ALTER TABLE `profiles` ADD COLUMN `email` varchar(320) NULL;
