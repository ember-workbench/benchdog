# Benchdog Migrate: django_split_customer_name, contract (post-deploy). Benchdog wrote this file from the plan.
# Plan hash: 37d6a1e239840b497216a3509ee9674614ce3579f7d2094854f15530343889e4
# It removes the old columns. There is no way back from it without a restore.
from django.db import migrations

from benchdog_migrate.django import contracted, guard


def check_ledger(apps, schema_editor):
    """The ledger guard: this migration fails when the phase is not cleanup_merged."""
    guard("django_split_customer_name", phase="cleanup_merged", plan_hash="37d6a1e239840b497216a3509ee9674614ce3579f7d2094854f15530343889e4")


def mark_contracted(apps, schema_editor):
    contracted("django_split_customer_name")


class Migration(migrations.Migration):
    atomic = False

    dependencies = [("shop", "0002_benchdog_django_split_customer_name_expand")]

    operations = [
        migrations.RunPython(check_ledger),
        migrations.RemoveField(model_name="customer", name="name"),
        migrations.RunPython(mark_contracted),
    ]
