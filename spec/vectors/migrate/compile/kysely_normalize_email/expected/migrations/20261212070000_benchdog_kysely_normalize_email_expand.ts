// Benchdog Migrate: kysely_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
// Plan hash: e02e0f42b24e10973266691bf8f2c08cad76ab3951dfe66f8c7bbcc80856f37c
// Do not edit it. Change the plan, then run `benchdog migrate compile` again.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw("ALTER TABLE `users` ADD COLUMN `email_normalized` varchar(320) NULL").execute(db)
  await sql.raw("CREATE TRIGGER `bdm_kysely_normalize_email_ins` BEFORE INSERT ON `users` FOR EACH ROW BEGIN IF (`new`.`email` IS NOT NULL) AND (`new`.`email_normalized` IS NULL) THEN SET `new`.`email_normalized` = lower(trim(`new`.`email`)); ELSEIF (`new`.`email_normalized` IS NOT NULL) AND (`new`.`email` IS NULL) THEN SET `new`.`email` = `new`.`email_normalized`; END IF; END").execute(db)
  await sql.raw("CREATE TRIGGER `bdm_kysely_normalize_email_upd` BEFORE UPDATE ON `users` FOR EACH ROW BEGIN IF ((NOT (`new`.`email` <=> `old`.`email`))) AND (NOT ((NOT (`new`.`email_normalized` <=> `old`.`email_normalized`)))) AND ((NOT (`new`.`email` <=> `new`.`email_normalized`))) THEN SET `new`.`email_normalized` = lower(trim(`new`.`email`)); ELSEIF ((NOT (`new`.`email_normalized` <=> `old`.`email_normalized`))) AND (NOT ((NOT (`new`.`email` <=> `old`.`email`)))) AND ((NOT (`new`.`email_normalized` <=> lower(trim(`new`.`email`))))) THEN SET `new`.`email` = `new`.`email_normalized`; END IF; END").execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql.raw("DROP TRIGGER IF EXISTS `bdm_kysely_normalize_email_ins`").execute(db)
  await sql.raw("DROP TRIGGER IF EXISTS `bdm_kysely_normalize_email_upd`").execute(db)
  await sql.raw("ALTER TABLE `users` DROP COLUMN `email_normalized`").execute(db)
}
