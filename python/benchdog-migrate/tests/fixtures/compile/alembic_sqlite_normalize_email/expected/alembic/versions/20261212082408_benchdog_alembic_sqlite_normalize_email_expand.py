"""Benchdog Migrate: alembic_sqlite_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
Plan hash: 12c5d15d9aace65712a7836ae6c99d4851ebd086830821fb8003658a7a76911e
Do not edit it. Change the plan, then run `benchdog migrate compile` again.
"""

from alembic import op

revision = "20261212082408"
down_revision = "20261212082332"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("ALTER TABLE \"users\" ADD COLUMN \"email_normalized\" varchar(320) NULL")
    bind.exec_driver_sql("CREATE TRIGGER \"bdm_alembic_sqlite_normalize_email_ins_fwd\" AFTER INSERT ON \"users\" FOR EACH ROW WHEN (\"new\".\"email\" IS NOT NULL) AND (\"new\".\"email_normalized\" IS NULL) BEGIN UPDATE \"users\" SET \"email_normalized\" = lower(trim(\"email\")) WHERE \"id\" = \"new\".\"id\"; END")
    bind.exec_driver_sql("CREATE TRIGGER \"bdm_alembic_sqlite_normalize_email_ins_rev\" AFTER INSERT ON \"users\" FOR EACH ROW WHEN (\"new\".\"email_normalized\" IS NOT NULL) AND (\"new\".\"email\" IS NULL) BEGIN UPDATE \"users\" SET \"email\" = \"email_normalized\" WHERE \"id\" = \"new\".\"id\"; END")
    bind.exec_driver_sql("CREATE TRIGGER \"bdm_alembic_sqlite_normalize_email_upd_fwd\" AFTER UPDATE ON \"users\" FOR EACH ROW WHEN ((\"new\".\"email\" IS NOT \"old\".\"email\")) AND (NOT ((\"new\".\"email_normalized\" IS NOT \"old\".\"email_normalized\"))) AND ((\"new\".\"email\" IS NOT \"new\".\"email_normalized\")) BEGIN UPDATE \"users\" SET \"email_normalized\" = lower(trim(\"email\")) WHERE \"id\" = \"new\".\"id\"; END")
    bind.exec_driver_sql("CREATE TRIGGER \"bdm_alembic_sqlite_normalize_email_upd_rev\" AFTER UPDATE ON \"users\" FOR EACH ROW WHEN ((\"new\".\"email_normalized\" IS NOT \"old\".\"email_normalized\")) AND (NOT ((\"new\".\"email\" IS NOT \"old\".\"email\"))) AND ((\"new\".\"email_normalized\" IS NOT lower(trim(\"new\".\"email\")))) BEGIN UPDATE \"users\" SET \"email\" = \"email_normalized\" WHERE \"id\" = \"new\".\"id\"; END")


def downgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_sqlite_normalize_email_ins_fwd\"")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_sqlite_normalize_email_ins_rev\"")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_sqlite_normalize_email_upd_fwd\"")
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_sqlite_normalize_email_upd_rev\"")
    bind.exec_driver_sql("ALTER TABLE \"users\" DROP COLUMN \"email_normalized\"")
