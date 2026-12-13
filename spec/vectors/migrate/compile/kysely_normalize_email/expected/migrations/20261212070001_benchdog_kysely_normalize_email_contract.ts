// Benchdog Migrate: kysely_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
// benchdog:phase post
// Plan hash: e02e0f42b24e10973266691bf8f2c08cad76ab3951dfe66f8c7bbcc80856f37c
// It starts with the ledger guard: it fails when the phase is not cleanup_merged.
// It removes the old columns. There is no way back from it without a restore.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw("DROP TEMPORARY TABLE IF EXISTS `bdm_guard_kysely_normalize_email`").execute(db)
  await sql.raw("CREATE TEMPORARY TABLE `bdm_guard_kysely_normalize_email` (`in_cleanup_merged_phase` integer NOT NULL CHECK (`in_cleanup_merged_phase` = 1))").execute(db)
  await sql.raw("INSERT INTO `bdm_guard_kysely_normalize_email` (`in_cleanup_merged_phase`) SELECT (SELECT 1 FROM `benchdog_migrations` WHERE `id` = 'kysely_normalize_email' AND `phase` = 'cleanup_merged' AND `status` = 'active' AND `plan_hash` = 'e02e0f42b24e10973266691bf8f2c08cad76ab3951dfe66f8c7bbcc80856f37c')").execute(db)
  await sql.raw("DROP TABLE `bdm_guard_kysely_normalize_email`").execute(db)
  await sql.raw("DROP TRIGGER IF EXISTS `bdm_kysely_normalize_email_ins`").execute(db)
  await sql.raw("DROP TRIGGER IF EXISTS `bdm_kysely_normalize_email_upd`").execute(db)
  await sql.raw("ALTER TABLE `users` MODIFY `email_normalized` varchar(320) NOT NULL").execute(db)
  await sql.raw("ALTER TABLE `users` DROP COLUMN `email`").execute(db)
}

export async function down(_db: Kysely<unknown>): Promise<void> {
  throw new Error("Benchdog Migrate: kysely_normalize_email removed the old columns.")
}
