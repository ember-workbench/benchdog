"""Benchdog Migrate: alembic_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
Plan hash: 6c9b63c3009ccf23a5474e86400d5a1d9645041355fc574afb70a4174a24ef75
Do not edit it. Change the plan, then run `benchdog migrate compile` again.
"""

from alembic import op

revision = "20261212070000"
down_revision = "a1b2c3d4e5f6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("ALTER TABLE \"users\" ADD COLUMN \"email_normalized\" varchar(320) NULL")
    bind.exec_driver_sql("CREATE OR REPLACE FUNCTION \"bdm_alembic_normalize_email_sync\"() RETURNS trigger AS $bdm$ BEGIN IF TG_OP = 'INSERT' THEN IF (\"new\".\"email\" IS NOT NULL) AND (\"new\".\"email_normalized\" IS NULL) THEN \"new\".\"email_normalized\" := lower(trim(\"new\".\"email\")); ELSIF (\"new\".\"email_normalized\" IS NOT NULL) AND (\"new\".\"email\" IS NULL) THEN \"new\".\"email\" := \"new\".\"email_normalized\"; END IF; ELSIF ((\"new\".\"email\" IS DISTINCT FROM \"old\".\"email\")) AND (NOT ((\"new\".\"email_normalized\" IS DISTINCT FROM \"old\".\"email_normalized\"))) AND ((\"new\".\"email\" IS DISTINCT FROM \"new\".\"email_normalized\")) THEN \"new\".\"email_normalized\" := lower(trim(\"new\".\"email\")); ELSIF ((\"new\".\"email_normalized\" IS DISTINCT FROM \"old\".\"email_normalized\")) AND (NOT ((\"new\".\"email\" IS DISTINCT FROM \"old\".\"email\"))) AND ((\"new\".\"email_normalized\" IS DISTINCT FROM lower(trim(\"new\".\"email\")))) THEN \"new\".\"email\" := \"new\".\"email_normalized\"; END IF; RETURN NEW; END $bdm$ LANGUAGE plpgsql")
    bind.exec_driver_sql("CREATE TRIGGER \"bdm_alembic_normalize_email_sync\" BEFORE INSERT OR UPDATE ON \"users\" FOR EACH ROW EXECUTE FUNCTION \"bdm_alembic_normalize_email_sync\"()")


def downgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("DROP TRIGGER IF EXISTS \"bdm_alembic_normalize_email_sync\" ON \"users\"")
    bind.exec_driver_sql("DROP FUNCTION IF EXISTS \"bdm_alembic_normalize_email_sync\"()")
    bind.exec_driver_sql("ALTER TABLE \"users\" DROP COLUMN \"email_normalized\"")
