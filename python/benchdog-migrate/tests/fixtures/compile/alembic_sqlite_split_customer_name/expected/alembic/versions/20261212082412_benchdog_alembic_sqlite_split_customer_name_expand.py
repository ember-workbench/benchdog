"""Benchdog Migrate: alembic_sqlite_split_customer_name, expand (pre-deploy). Benchdog wrote this file from the plan.
Plan hash: 3b7c7fc41e23d8407391e25beab5cdaddddf7d567a79013050f753af3e658915
Do not edit it. Change the plan, then run `benchdog migrate compile` again.
"""

from alembic import op

revision = "20261212082412"
down_revision = "20261212082332"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("ALTER TABLE \"customers\" ADD COLUMN \"first_name\" text NULL")
    bind.exec_driver_sql("ALTER TABLE \"customers\" ADD COLUMN \"last_name\" text NULL")


def downgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("ALTER TABLE \"customers\" DROP COLUMN \"first_name\"")
    bind.exec_driver_sql("ALTER TABLE \"customers\" DROP COLUMN \"last_name\"")
