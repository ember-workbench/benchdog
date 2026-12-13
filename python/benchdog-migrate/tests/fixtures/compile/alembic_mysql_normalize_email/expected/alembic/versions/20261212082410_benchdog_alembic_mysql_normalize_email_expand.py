"""Benchdog Migrate: alembic_mysql_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
Plan hash: 6b519666b27f160c6647d66b13fd602ed8697cc5ee5651eb857b5e4159a17e66
Do not edit it. Change the plan, then run `benchdog migrate compile` again.
"""

from alembic import op

revision = "20261212082410"
down_revision = "20261212082335"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("ALTER TABLE `users` ADD COLUMN `email_normalized` varchar(320) NULL")
    bind.exec_driver_sql("CREATE TRIGGER `bdm_alembic_mysql_normalize_email_ins` BEFORE INSERT ON `users` FOR EACH ROW BEGIN IF (`new`.`email` IS NOT NULL) AND (`new`.`email_normalized` IS NULL) THEN SET `new`.`email_normalized` = lower(trim(`new`.`email`)); ELSEIF (`new`.`email_normalized` IS NOT NULL) AND (`new`.`email` IS NULL) THEN SET `new`.`email` = `new`.`email_normalized`; END IF; END")
    bind.exec_driver_sql("CREATE TRIGGER `bdm_alembic_mysql_normalize_email_upd` BEFORE UPDATE ON `users` FOR EACH ROW BEGIN IF ((NOT (`new`.`email` <=> `old`.`email`))) AND (NOT ((NOT (`new`.`email_normalized` <=> `old`.`email_normalized`)))) AND ((NOT (`new`.`email` <=> `new`.`email_normalized`))) THEN SET `new`.`email_normalized` = lower(trim(`new`.`email`)); ELSEIF ((NOT (`new`.`email_normalized` <=> `old`.`email_normalized`))) AND (NOT ((NOT (`new`.`email` <=> `old`.`email`)))) AND ((NOT (`new`.`email_normalized` <=> lower(trim(`new`.`email`))))) THEN SET `new`.`email` = `new`.`email_normalized`; END IF; END")


def downgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS `bdm_alembic_mysql_normalize_email_ins`")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS `bdm_alembic_mysql_normalize_email_upd`")
    bind.exec_driver_sql("ALTER TABLE `users` DROP COLUMN `email_normalized`")
