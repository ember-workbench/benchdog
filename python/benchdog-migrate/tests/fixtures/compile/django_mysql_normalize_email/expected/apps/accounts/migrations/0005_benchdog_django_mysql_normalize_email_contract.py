# Benchdog Migrate: django_mysql_normalize_email, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: 92069dffad0da199e882631cb03ff59f99ed6a620a2b8a78da58a8d7c526fd85
# It removes the old columns. There is no way back from it without a restore.
from django.db import migrations, models

from benchdog_migrate.django import contracted, guard


def check_ledger(apps, schema_editor):
    """The ledger guard: this migration fails when the phase is not cleanup_merged."""
    guard("django_mysql_normalize_email", phase="cleanup_merged", plan_hash="92069dffad0da199e882631cb03ff59f99ed6a620a2b8a78da58a8d7c526fd85")


def mark_contracted(apps, schema_editor):
    contracted("django_mysql_normalize_email")


class Migration(migrations.Migration):
    atomic = False

    dependencies = [("accounts", "0004_benchdog_django_mysql_normalize_email_expand")]

    operations = [
        migrations.RunPython(check_ledger),
        # The sync triggers go before the old columns go.
        migrations.RunSQL(sql=[
            "DROP TRIGGER IF EXISTS `bdm_django_mysql_normalize_email_ins`",
            "DROP TRIGGER IF EXISTS `bdm_django_mysql_normalize_email_upd`",
        ]),
        migrations.AlterField(
            model_name="user",
            name="email_normalized",
            field=models.CharField(max_length=320),
        ),
        migrations.RemoveField(model_name="user", name="email"),
        migrations.RunPython(mark_contracted),
    ]
