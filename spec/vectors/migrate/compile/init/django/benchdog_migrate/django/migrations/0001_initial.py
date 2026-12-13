# Benchdog Migrate: the ledger. These tables hold the phase, the jobs, the checks, the
# writers and the events of each migration. The compiler of Benchdog wrote this file
# (packages/migrate). Do not edit it.
from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True

    dependencies = []

    operations = [
        migrations.CreateModel(
            name="BenchdogMigration",
            fields=[
                ("id", models.CharField(max_length=255, primary_key=True, serialize=False)),
                ("plan_hash", models.CharField(max_length=64)),
                ("spec_version", models.IntegerField()),
                ("shape", models.CharField(max_length=255)),
                ("phase", models.CharField(max_length=255)),
                ("status", models.CharField(max_length=255, default="active")),
                ("phase_entered_at", models.DateTimeField()),
                ("sync_mode", models.CharField(max_length=255)),
                ("flag_key", models.CharField(max_length=255)),
                ("owner", models.CharField(max_length=255)),
                ("deadline", models.DateField(null=True)),
                ("finalized_by", models.CharField(max_length=255, null=True)),
                ("blocked_by", models.CharField(max_length=255, null=True)),
                ("last_audit_hash", models.CharField(max_length=255, null=True)),
                ("read_percent", models.IntegerField(default=0)),
                ("created_at", models.DateTimeField()),
                ("updated_at", models.DateTimeField()),
            ],
            options={
                "db_table": "benchdog_migrations",
            },
        ),
        migrations.CreateModel(
            name="MigrationJob",
            fields=[
                ("id", models.BigAutoField(primary_key=True, serialize=False)),
                ("migration_id", models.CharField(max_length=255)),
                ("kind", models.CharField(max_length=255)),
                ("status", models.CharField(max_length=255, default="pending")),
                ("cursor", models.TextField(null=True)),
                ("batch_size", models.IntegerField()),
                ("rows_total", models.BigIntegerField(null=True)),
                ("rows_done", models.BigIntegerField(default=0)),
                ("attempts", models.IntegerField(default=0)),
                ("throttle_reason", models.CharField(max_length=255, null=True)),
                ("last_error", models.TextField(null=True)),
                ("started_at", models.DateTimeField(null=True)),
                ("finished_at", models.DateTimeField(null=True)),
                ("updated_at", models.DateTimeField()),
            ],
            options={
                "db_table": "benchdog_migration_jobs",
                "indexes": [models.Index(fields=["migration_id", "kind"], name="bdm_jobs_1_idx")],
            },
        ),
        migrations.CreateModel(
            name="MigrationCheck",
            fields=[
                ("id", models.BigAutoField(primary_key=True, serialize=False)),
                ("migration_id", models.CharField(max_length=255)),
                ("kind", models.CharField(max_length=255)),
                ("direction", models.CharField(max_length=255)),
                ("name", models.CharField(max_length=255, null=True)),
                ("rows_compared", models.BigIntegerField(default=0)),
                ("mismatches", models.BigIntegerField(default=0)),
                ("sample_keys", models.TextField(null=True)),
                ("ran_at", models.DateTimeField()),
            ],
            options={
                "db_table": "benchdog_migration_checks",
                "indexes": [models.Index(fields=["migration_id", "kind", "direction"], name="bdm_checks_1_idx")],
            },
        ),
        migrations.CreateModel(
            name="MigrationCounter",
            fields=[
                ("id", models.BigAutoField(primary_key=True, serialize=False)),
                ("migration_id", models.CharField(max_length=255)),
                ("kind", models.CharField(max_length=255)),
                ("direction", models.CharField(max_length=255)),
                ("bucket_at", models.DateTimeField()),
                ("compared", models.BigIntegerField(default=0)),
                ("mismatches", models.BigIntegerField(default=0)),
            ],
            options={
                "db_table": "benchdog_migration_counters",
                "constraints": [models.UniqueConstraint(fields=["migration_id", "kind", "direction", "bucket_at"], name="bdm_counters_1_uniq")],
            },
        ),
        migrations.CreateModel(
            name="MigrationWriter",
            fields=[
                ("id", models.BigAutoField(primary_key=True, serialize=False)),
                ("migration_id", models.CharField(max_length=255)),
                ("service", models.CharField(max_length=255)),
                ("build", models.CharField(max_length=255)),
                ("dual_write_ready", models.BooleanField(default=False)),
                ("last_seen_at", models.DateTimeField()),
            ],
            options={
                "db_table": "benchdog_migration_writers",
                "constraints": [models.UniqueConstraint(fields=["migration_id", "service", "build"], name="bdm_writers_1_uniq")],
            },
        ),
        migrations.CreateModel(
            name="MigrationEvent",
            fields=[
                ("id", models.BigAutoField(primary_key=True, serialize=False)),
                ("migration_id", models.CharField(max_length=255)),
                ("action", models.CharField(max_length=255)),
                ("from_phase", models.CharField(max_length=255, null=True)),
                ("to_phase", models.CharField(max_length=255)),
                ("from_status", models.CharField(max_length=255, null=True)),
                ("to_status", models.CharField(max_length=255)),
                ("actor_kind", models.CharField(max_length=255)),
                ("actor_id", models.CharField(max_length=255)),
                ("approved_by", models.CharField(max_length=255, null=True)),
                ("reason", models.TextField(null=True)),
                ("hash", models.CharField(max_length=64)),
                ("at", models.DateTimeField()),
            ],
            options={
                "db_table": "benchdog_migration_events",
                "indexes": [models.Index(fields=["migration_id", "at"], name="bdm_events_1_idx")],
            },
        ),
        migrations.CreateModel(
            name="MigrationTombstone",
            fields=[
                ("id", models.BigAutoField(primary_key=True, serialize=False)),
                ("migration_id", models.CharField(max_length=255)),
                ("key", models.CharField(max_length=255)),
                ("deleted_at", models.DateTimeField()),
            ],
            options={
                "db_table": "benchdog_migration_tombstones",
                "constraints": [models.UniqueConstraint(fields=["migration_id", "key"], name="bdm_tombstones_1_uniq")],
            },
        ),
    ]
