"""Benchdog Migrate: alembic_sqlite_split_customer_name, contract (post-deploy). Benchdog wrote this file from the plan.
benchdog:phase post
Plan hash: 3b7c7fc41e23d8407391e25beab5cdaddddf7d567a79013050f753af3e658915
It starts with the ledger guard: it fails when the phase is not cleanup_merged.
It removes the old columns. There is no way back from it without a restore.
"""

from alembic import op

revision = "20261212082414"
down_revision = "20261212082412"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("CREATE TEMPORARY TABLE \"bdm_guard_alembic_sqlite_split_customer_name\" (\"in_cleanup_merged_phase\" integer NOT NULL CHECK (\"in_cleanup_merged_phase\" = 1))")
    bind.exec_driver_sql("INSERT INTO \"bdm_guard_alembic_sqlite_split_customer_name\" (\"in_cleanup_merged_phase\") SELECT (SELECT 1 FROM \"benchdog_migrations\" WHERE \"id\" = 'alembic_sqlite_split_customer_name' AND \"phase\" = 'cleanup_merged' AND \"status\" = 'active' AND \"plan_hash\" = '3b7c7fc41e23d8407391e25beab5cdaddddf7d567a79013050f753af3e658915')")
    bind.exec_driver_sql("DROP TABLE \"bdm_guard_alembic_sqlite_split_customer_name\"")
    bind.exec_driver_sql("ALTER TABLE \"customers\" DROP COLUMN \"name\"")


def downgrade() -> None:
    raise RuntimeError("Benchdog Migrate: alembic_sqlite_split_customer_name removed the old columns.")
