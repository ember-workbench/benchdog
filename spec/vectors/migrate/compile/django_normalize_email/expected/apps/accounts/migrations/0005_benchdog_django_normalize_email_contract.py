# Benchdog Migrate: django_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: bab2e2c47ab2db8d5596f07854cb046eed004e5cf62f8c0b120088ca45b60842
# It removes the old columns. There is no way back from it without a restore.
from django.db import migrations, models

from benchdog_migrate.django import contracted, guard


def check_ledger(apps, schema_editor):
    """The ledger guard: this migration fails when the phase is not cleanup_merged."""
    guard("django_normalize_email", phase="cleanup_merged", plan_hash="bab2e2c47ab2db8d5596f07854cb046eed004e5cf62f8c0b120088ca45b60842")


def mark_contracted(apps, schema_editor):
    contracted("django_normalize_email")


class Migration(migrations.Migration):
    atomic = False

    dependencies = [("accounts", "0004_benchdog_django_normalize_email_expand")]

    operations = [
        migrations.RunPython(check_ledger),
        migrations.SeparateDatabaseAndState(
            database_operations=[
                migrations.RunSQL(
                    "ALTER TABLE \"accounts_user\" ADD CONSTRAINT \"bdm_django_normalize_email_email_normalized_not_null\" CHECK (\"email_normalized\" IS NOT NULL) NOT VALID",
                    migrations.RunSQL.noop,
                ),
                migrations.RunSQL(
                    "ALTER TABLE \"accounts_user\" VALIDATE CONSTRAINT \"bdm_django_normalize_email_email_normalized_not_null\"",
                    migrations.RunSQL.noop,
                ),
                migrations.RunSQL(
                    "ALTER TABLE \"accounts_user\" ALTER COLUMN \"email_normalized\" SET NOT NULL",
                    migrations.RunSQL.noop,
                ),
                migrations.RunSQL(
                    "ALTER TABLE \"accounts_user\" DROP CONSTRAINT \"bdm_django_normalize_email_email_normalized_not_null\"",
                    migrations.RunSQL.noop,
                ),
            ],
            state_operations=[
                migrations.AlterField(
                    model_name="user",
                    name="email_normalized",
                    field=models.CharField(max_length=320),
                ),
            ],
        ),
        migrations.RemoveField(model_name="user", name="email"),
        migrations.RunPython(mark_contracted),
    ]
