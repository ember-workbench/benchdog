"""Benchdog Migrate: alembic_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
benchdog:phase post
Plan hash: 6c9b63c3009ccf23a5474e86400d5a1d9645041355fc574afb70a4174a24ef75
It starts with the ledger guard: it fails when the phase is not cleanup_merged.
It removes the old columns. There is no way back from it without a restore.
"""

from alembic import op

revision = "20261212070001"
down_revision = "20261212070000"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("DO $bdm$ BEGIN IF NOT EXISTS (SELECT 1 FROM \"benchdog_migrations\" WHERE \"id\" = 'alembic_normalize_email' AND \"phase\" = 'cleanup_merged' AND \"status\" = 'active' AND \"plan_hash\" = '6c9b63c3009ccf23a5474e86400d5a1d9645041355fc574afb70a4174a24ef75') THEN RAISE EXCEPTION 'Benchdog Migrate: alembic_normalize_email is not in the cleanup_merged phase of this plan. Do not drop the old columns.'; END IF; END $bdm$")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_normalize_email_sync\" ON \"users\"")
    bind.exec_driver_sql("DROP FUNCTION IF EXISTS \"bdm_alembic_normalize_email_sync\"()")
    bind.exec_driver_sql("ALTER TABLE \"users\" ADD CONSTRAINT \"bdm_alembic_normalize_email_email_normalized_not_null\" CHECK (\"email_normalized\" IS NOT NULL) NOT VALID")
    bind.exec_driver_sql("ALTER TABLE \"users\" VALIDATE CONSTRAINT \"bdm_alembic_normalize_email_email_normalized_not_null\"")
    bind.exec_driver_sql("ALTER TABLE \"users\" ALTER COLUMN \"email_normalized\" SET NOT NULL")
    bind.exec_driver_sql("ALTER TABLE \"users\" DROP CONSTRAINT \"bdm_alembic_normalize_email_email_normalized_not_null\"")
    bind.exec_driver_sql("ALTER TABLE \"users\" DROP COLUMN \"email\"")


def downgrade() -> None:
    raise RuntimeError("Benchdog Migrate: alembic_normalize_email removed the old columns.")
