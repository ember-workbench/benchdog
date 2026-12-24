// Benchdog Migrate: the ledger. These tables hold the phase, the jobs, the checks, the
// writers and the events of each migration. Benchdog wrote this file.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw("CREATE TABLE \"benchdog_migrations\" (\n  \"id\" varchar(255) NOT NULL PRIMARY KEY,\n  \"plan_hash\" varchar(64) NOT NULL,\n  \"spec_version\" integer NOT NULL,\n  \"shape\" varchar(255) NOT NULL,\n  \"phase\" varchar(255) NOT NULL,\n  \"status\" varchar(255) NOT NULL DEFAULT 'active',\n  \"phase_entered_at\" timestamp(6) NOT NULL,\n  \"sync_mode\" varchar(255) NOT NULL,\n  \"flag_key\" varchar(255) NOT NULL,\n  \"owner\" varchar(255) NOT NULL,\n  \"deadline\" date NULL,\n  \"finalized_by\" varchar(255) NULL,\n  \"blocked_by\" varchar(255) NULL,\n  \"last_audit_hash\" varchar(255) NULL,\n  \"read_percent\" integer NOT NULL DEFAULT 0,\n  \"created_at\" timestamp(6) NOT NULL,\n  \"updated_at\" timestamp(6) NOT NULL\n)").execute(db)
  await sql.raw("CREATE TABLE \"benchdog_migration_jobs\" (\n  \"id\" bigserial PRIMARY KEY,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"kind\" varchar(255) NOT NULL,\n  \"status\" varchar(255) NOT NULL DEFAULT 'pending',\n  \"cursor\" text NULL,\n  \"batch_size\" integer NOT NULL,\n  \"rows_total\" bigint NULL,\n  \"rows_done\" bigint NOT NULL DEFAULT 0,\n  \"attempts\" integer NOT NULL DEFAULT 0,\n  \"throttle_reason\" varchar(255) NULL,\n  \"last_error\" text NULL,\n  \"started_at\" timestamp(6) NULL,\n  \"finished_at\" timestamp(6) NULL,\n  \"updated_at\" timestamp(6) NOT NULL\n)").execute(db)
  await sql.raw("CREATE INDEX \"idx_bdm_jobs_migration_id_kind\" ON \"benchdog_migration_jobs\" (\"migration_id\", \"kind\")").execute(db)
  await sql.raw("CREATE TABLE \"benchdog_migration_checks\" (\n  \"id\" bigserial PRIMARY KEY,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"kind\" varchar(255) NOT NULL,\n  \"direction\" varchar(255) NOT NULL,\n  \"name\" varchar(255) NULL,\n  \"rows_compared\" bigint NOT NULL DEFAULT 0,\n  \"mismatches\" bigint NOT NULL DEFAULT 0,\n  \"sample_keys\" text NULL,\n  \"ran_at\" timestamp(6) NOT NULL\n)").execute(db)
  await sql.raw("CREATE INDEX \"idx_bdm_checks_migration_id_kind_direction\" ON \"benchdog_migration_checks\" (\"migration_id\", \"kind\", \"direction\")").execute(db)
  await sql.raw("CREATE TABLE \"benchdog_migration_counters\" (\n  \"id\" bigserial PRIMARY KEY,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"kind\" varchar(255) NOT NULL,\n  \"direction\" varchar(255) NOT NULL,\n  \"bucket_at\" timestamp(6) NOT NULL,\n  \"compared\" bigint NOT NULL DEFAULT 0,\n  \"mismatches\" bigint NOT NULL DEFAULT 0\n)").execute(db)
  await sql.raw("CREATE UNIQUE INDEX \"idx_bdm_counters_migration_id_kind_direction_bucket_at\" ON \"benchdog_migration_counters\" (\"migration_id\", \"kind\", \"direction\", \"bucket_at\")").execute(db)
  await sql.raw("CREATE TABLE \"benchdog_migration_writers\" (\n  \"id\" bigserial PRIMARY KEY,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"service\" varchar(255) NOT NULL,\n  \"build\" varchar(255) NOT NULL,\n  \"dual_write_ready\" boolean NOT NULL DEFAULT false,\n  \"last_seen_at\" timestamp(6) NOT NULL\n)").execute(db)
  await sql.raw("CREATE UNIQUE INDEX \"idx_bdm_writers_migration_id_service_build\" ON \"benchdog_migration_writers\" (\"migration_id\", \"service\", \"build\")").execute(db)
  await sql.raw("CREATE TABLE \"benchdog_migration_events\" (\n  \"id\" bigserial PRIMARY KEY,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"action\" varchar(255) NOT NULL,\n  \"from_phase\" varchar(255) NULL,\n  \"to_phase\" varchar(255) NOT NULL,\n  \"from_status\" varchar(255) NULL,\n  \"to_status\" varchar(255) NOT NULL,\n  \"actor_kind\" varchar(255) NOT NULL,\n  \"actor_id\" varchar(255) NOT NULL,\n  \"approved_by\" varchar(255) NULL,\n  \"reason\" text NULL,\n  \"hash\" varchar(64) NOT NULL,\n  \"at\" timestamp(6) NOT NULL\n)").execute(db)
  await sql.raw("CREATE INDEX \"idx_bdm_events_migration_id_at\" ON \"benchdog_migration_events\" (\"migration_id\", \"at\")").execute(db)
  await sql.raw("CREATE TABLE \"benchdog_migration_tombstones\" (\n  \"id\" bigserial PRIMARY KEY,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"key\" varchar(255) NOT NULL,\n  \"deleted_at\" timestamp(6) NOT NULL\n)").execute(db)
  await sql.raw("CREATE UNIQUE INDEX \"idx_bdm_tombstones_migration_id_key\" ON \"benchdog_migration_tombstones\" (\"migration_id\", \"key\")").execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql.raw("DROP TABLE \"benchdog_migration_tombstones\"").execute(db)
  await sql.raw("DROP TABLE \"benchdog_migration_events\"").execute(db)
  await sql.raw("DROP TABLE \"benchdog_migration_writers\"").execute(db)
  await sql.raw("DROP TABLE \"benchdog_migration_counters\"").execute(db)
  await sql.raw("DROP TABLE \"benchdog_migration_checks\"").execute(db)
  await sql.raw("DROP TABLE \"benchdog_migration_jobs\"").execute(db)
  await sql.raw("DROP TABLE \"benchdog_migrations\"").execute(db)
}
