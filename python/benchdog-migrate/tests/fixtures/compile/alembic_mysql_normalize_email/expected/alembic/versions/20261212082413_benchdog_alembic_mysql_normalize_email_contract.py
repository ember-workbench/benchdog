"""Benchdog Migrate: alembic_mysql_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
benchdog:phase post
Plan hash: 6b519666b27f160c6647d66b13fd602ed8697cc5ee5651eb857b5e4159a17e66
It starts with the ledger guard: it fails when the phase is not cleanup_merged.
It removes the old columns. There is no way back from it without a restore.
"""

from alembic import op

revision = "20261212082413"
down_revision = "20261212082410"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("CREATE TEMPORARY TABLE `bdm_guard_alembic_mysql_normalize_email` (`in_cleanup_merged_phase` integer NOT NULL CHECK (`in_cleanup_merged_phase` = 1))")
    bind.exec_driver_sql("INSERT INTO `bdm_guard_alembic_mysql_normalize_email` (`in_cleanup_merged_phase`) SELECT (SELECT 1 FROM `benchdog_migrations` WHERE `id` = 'alembic_mysql_normalize_email' AND `phase` = 'cleanup_merged' AND `status` = 'active' AND `plan_hash` = '6b519666b27f160c6647d66b13fd602ed8697cc5ee5651eb857b5e4159a17e66')")
    bind.exec_driver_sql("DROP TABLE `bdm_guard_alembic_mysql_normalize_email`")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS `bdm_alembic_mysql_normalize_email_ins`")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS `bdm_alembic_mysql_normalize_email_upd`")
    bind.exec_driver_sql("ALTER TABLE `users` MODIFY `email_normalized` varchar(320) NOT NULL")
    bind.exec_driver_sql("ALTER TABLE `users` DROP COLUMN `email`")


def downgrade() -> None:
    raise RuntimeError("Benchdog Migrate: alembic_mysql_normalize_email removed the old columns.")
