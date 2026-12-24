"""Benchdog Migrate: alembic_sqlite_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
benchdog:phase post
Plan hash: 12c5d15d9aace65712a7836ae6c99d4851ebd086830821fb8003658a7a76911e
It starts with the ledger guard: it fails when the phase is not cleanup_merged.
It removes the old columns. There is no way back from it without a restore.
"""

from alembic import op

revision = "20261212082410"
down_revision = "20261212082408"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("CREATE TEMPORARY TABLE \"bdm_guard_alembic_sqlite_normalize_email\" (\"in_cleanup_merged_phase\" integer NOT NULL CHECK (\"in_cleanup_merged_phase\" = 1))")
    bind.exec_driver_sql("INSERT INTO \"bdm_guard_alembic_sqlite_normalize_email\" (\"in_cleanup_merged_phase\") SELECT (SELECT 1 FROM \"benchdog_migrations\" WHERE \"id\" = 'alembic_sqlite_normalize_email' AND \"phase\" = 'cleanup_merged' AND \"status\" = 'active' AND \"plan_hash\" = '12c5d15d9aace65712a7836ae6c99d4851ebd086830821fb8003658a7a76911e')")
    bind.exec_driver_sql("DROP TABLE \"bdm_guard_alembic_sqlite_normalize_email\"")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_sqlite_normalize_email_ins_fwd\"")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_sqlite_normalize_email_ins_rev\"")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_sqlite_normalize_email_upd_fwd\"")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_sqlite_normalize_email_upd_rev\"")
    bind.exec_driver_sql("ALTER TABLE \"users\" DROP COLUMN \"email\"")


def downgrade() -> None:
    raise RuntimeError("Benchdog Migrate: alembic_sqlite_normalize_email removed the old columns.")
