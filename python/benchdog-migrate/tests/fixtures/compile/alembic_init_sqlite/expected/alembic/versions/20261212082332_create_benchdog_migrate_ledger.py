"""Benchdog Migrate: the ledger. These tables hold the phase, the jobs, the checks, the
writers and the events of each migration. Benchdog wrote this file.
"""

from alembic import op

revision = "20261212082332"
down_revision = "a1b2c3d4e5f6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("CREATE TABLE \"benchdog_migrations\" (\n  \"id\" varchar(255) NOT NULL PRIMARY KEY,\n  \"plan_hash\" varchar(64) NOT NULL,\n  \"spec_version\" integer NOT NULL,\n  \"shape\" varchar(255) NOT NULL,\n  \"phase\" varchar(255) NOT NULL,\n  \"status\" varchar(255) NOT NULL DEFAULT 'active',\n  \"phase_entered_at\" datetime(6) NOT NULL,\n  \"sync_mode\" varchar(255) NOT NULL,\n  \"flag_key\" varchar(255) NOT NULL,\n  \"owner\" varchar(255) NOT NULL,\n  \"deadline\" date NULL,\n  \"finalized_by\" varchar(255) NULL,\n  \"blocked_by\" varchar(255) NULL,\n  \"last_audit_hash\" varchar(255) NULL,\n  \"read_percent\" integer NOT NULL DEFAULT 0,\n  \"created_at\" datetime(6) NOT NULL,\n  \"updated_at\" datetime(6) NOT NULL\n)")
    bind.exec_driver_sql("CREATE TABLE \"benchdog_migration_jobs\" (\n  \"id\" integer PRIMARY KEY AUTOINCREMENT,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"kind\" varchar(255) NOT NULL,\n  \"status\" varchar(255) NOT NULL DEFAULT 'pending',\n  \"cursor\" text NULL,\n  \"batch_size\" integer NOT NULL,\n  \"rows_total\" bigint NULL,\n  \"rows_done\" bigint NOT NULL DEFAULT 0,\n  \"attempts\" integer NOT NULL DEFAULT 0,\n  \"throttle_reason\" varchar(255) NULL,\n  \"last_error\" text NULL,\n  \"started_at\" datetime(6) NULL,\n  \"finished_at\" datetime(6) NULL,\n  \"updated_at\" datetime(6) NOT NULL\n)")
    bind.exec_driver_sql("CREATE INDEX \"idx_bdm_jobs_migration_id_kind\" ON \"benchdog_migration_jobs\" (\"migration_id\", \"kind\")")
    bind.exec_driver_sql("CREATE TABLE \"benchdog_migration_checks\" (\n  \"id\" integer PRIMARY KEY AUTOINCREMENT,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"kind\" varchar(255) NOT NULL,\n  \"direction\" varchar(255) NOT NULL,\n  \"name\" varchar(255) NULL,\n  \"rows_compared\" bigint NOT NULL DEFAULT 0,\n  \"mismatches\" bigint NOT NULL DEFAULT 0,\n  \"sample_keys\" text NULL,\n  \"ran_at\" datetime(6) NOT NULL\n)")
    bind.exec_driver_sql("CREATE INDEX \"idx_bdm_checks_migration_id_kind_direction\" ON \"benchdog_migration_checks\" (\"migration_id\", \"kind\", \"direction\")")
    bind.exec_driver_sql("CREATE TABLE \"benchdog_migration_counters\" (\n  \"id\" integer PRIMARY KEY AUTOINCREMENT,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"kind\" varchar(255) NOT NULL,\n  \"direction\" varchar(255) NOT NULL,\n  \"bucket_at\" datetime(6) NOT NULL,\n  \"compared\" bigint NOT NULL DEFAULT 0,\n  \"mismatches\" bigint NOT NULL DEFAULT 0\n)")
    bind.exec_driver_sql("CREATE UNIQUE INDEX \"idx_bdm_counters_migration_id_kind_direction_bucket_at\" ON \"benchdog_migration_counters\" (\"migration_id\", \"kind\", \"direction\", \"bucket_at\")")
    bind.exec_driver_sql("CREATE TABLE \"benchdog_migration_writers\" (\n  \"id\" integer PRIMARY KEY AUTOINCREMENT,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"service\" varchar(255) NOT NULL,\n  \"build\" varchar(255) NOT NULL,\n  \"dual_write_ready\" boolean NOT NULL DEFAULT 0,\n  \"last_seen_at\" datetime(6) NOT NULL\n)")
    bind.exec_driver_sql("CREATE UNIQUE INDEX \"idx_bdm_writers_migration_id_service_build\" ON \"benchdog_migration_writers\" (\"migration_id\", \"service\", \"build\")")
    bind.exec_driver_sql("CREATE TABLE \"benchdog_migration_events\" (\n  \"id\" integer PRIMARY KEY AUTOINCREMENT,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"action\" varchar(255) NOT NULL,\n  \"from_phase\" varchar(255) NULL,\n  \"to_phase\" varchar(255) NOT NULL,\n  \"from_status\" varchar(255) NULL,\n  \"to_status\" varchar(255) NOT NULL,\n  \"actor_kind\" varchar(255) NOT NULL,\n  \"actor_id\" varchar(255) NOT NULL,\n  \"approved_by\" varchar(255) NULL,\n  \"reason\" text NULL,\n  \"hash\" varchar(64) NOT NULL,\n  \"at\" datetime(6) NOT NULL\n)")
    bind.exec_driver_sql("CREATE INDEX \"idx_bdm_events_migration_id_at\" ON \"benchdog_migration_events\" (\"migration_id\", \"at\")")
    bind.exec_driver_sql("CREATE TABLE \"benchdog_migration_tombstones\" (\n  \"id\" integer PRIMARY KEY AUTOINCREMENT,\n  \"migration_id\" varchar(255) NOT NULL,\n  \"key\" varchar(255) NOT NULL,\n  \"deleted_at\" datetime(6) NOT NULL\n)")
    bind.exec_driver_sql("CREATE UNIQUE INDEX \"idx_bdm_tombstones_migration_id_key\" ON \"benchdog_migration_tombstones\" (\"migration_id\", \"key\")")


def downgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("DROP TABLE \"benchdog_migration_tombstones\"")
    bind.exec_driver_sql("DROP TABLE \"benchdog_migration_events\"")
    bind.exec_driver_sql("DROP TABLE \"benchdog_migration_writers\"")
    bind.exec_driver_sql("DROP TABLE \"benchdog_migration_counters\"")
    bind.exec_driver_sql("DROP TABLE \"benchdog_migration_checks\"")
    bind.exec_driver_sql("DROP TABLE \"benchdog_migration_jobs\"")
    bind.exec_driver_sql("DROP TABLE \"benchdog_migrations\"")
