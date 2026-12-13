"""Benchdog Migrate: alembic_postgres_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
benchdog:phase post
Plan hash: 2b7e9b1494097ff9ca248f4c881717324288642d7ed3eff1ae4a4db4879be1fe
It starts with the ledger guard: it fails when the phase is not cleanup_merged.
It removes the old columns. There is no way back from it without a restore.
"""

from alembic import op

revision = "20261212082411"
down_revision = "20261212082409"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("DO $bdm$ BEGIN IF NOT EXISTS (SELECT 1 FROM \"benchdog_migrations\" WHERE \"id\" = 'alembic_postgres_normalize_email' AND \"phase\" = 'cleanup_merged' AND \"status\" = 'active' AND \"plan_hash\" = '2b7e9b1494097ff9ca248f4c881717324288642d7ed3eff1ae4a4db4879be1fe') THEN RAISE EXCEPTION 'Benchdog Migrate: alembic_postgres_normalize_email is not in the cleanup_merged phase of this plan. Do not drop the old columns.'; END IF; END $bdm$")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_postgres_normalize_email_sync\" ON \"users\"")
    bind.exec_driver_sql("DROP FUNCTION IF EXISTS \"bdm_alembic_postgres_normalize_email_sync\"()")
    bind.exec_driver_sql("ALTER TABLE \"users\" ADD CONSTRAINT \"bdm_alembic_postgres_normalize_email_email_normalized_not_null\" CHECK (\"email_normalized\" IS NOT NULL) NOT VALID")
    bind.exec_driver_sql("ALTER TABLE \"users\" VALIDATE CONSTRAINT \"bdm_alembic_postgres_normalize_email_email_normalized_not_null\"")
    bind.exec_driver_sql("ALTER TABLE \"users\" ALTER COLUMN \"email_normalized\" SET NOT NULL")
    bind.exec_driver_sql("ALTER TABLE \"users\" DROP CONSTRAINT \"bdm_alembic_postgres_normalize_email_email_normalized_not_null\"")
    bind.exec_driver_sql("ALTER TABLE \"users\" DROP COLUMN \"email\"")


def downgrade() -> None:
    raise RuntimeError("Benchdog Migrate: alembic_postgres_normalize_email removed the old columns.")
