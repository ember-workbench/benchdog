# Benchdog Migrate: django_sqlite_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: e56e584644e0c620916dd83ce7b2a95eb29e66bf2e642eb19a2ba31a49966450
# It removes the old columns. There is no way back from it without a restore.
from django.db import migrations, models

from benchdog_migrate.django import contracted, guard


def check_ledger(apps, schema_editor):
    """The ledger guard: this migration fails when the phase is not cleanup_merged."""
    guard("django_sqlite_normalize_email", phase="cleanup_merged", plan_hash="e56e584644e0c620916dd83ce7b2a95eb29e66bf2e642eb19a2ba31a49966450")


def mark_contracted(apps, schema_editor):
    contracted("django_sqlite_normalize_email")


class Migration(migrations.Migration):
    atomic = False

    dependencies = [("accounts", "0004_benchdog_django_sqlite_normalize_email_expand")]

    operations = [
        migrations.RunPython(check_ledger),
        # The sync triggers go before the old columns go.
        migrations.RunSQL(sql=[
            "DROP TRIGGER IF EXISTS \"bdm_django_sqlite_normalize_email_ins_fwd\"",
            "DROP TRIGGER IF EXISTS \"bdm_django_sqlite_normalize_email_ins_rev\"",
            "DROP TRIGGER IF EXISTS \"bdm_django_sqlite_normalize_email_upd_fwd\"",
            "DROP TRIGGER IF EXISTS \"bdm_django_sqlite_normalize_email_upd_rev\"",
        ]),
        migrations.AlterField(
            model_name="user",
            name="email_normalized",
            field=models.CharField(max_length=320),
        ),
        migrations.RemoveField(model_name="user", name="email"),
        migrations.RunPython(mark_contracted),
    ]
