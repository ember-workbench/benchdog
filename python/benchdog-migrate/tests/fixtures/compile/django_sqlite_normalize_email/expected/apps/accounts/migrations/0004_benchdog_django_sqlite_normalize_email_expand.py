# Benchdog Migrate: django_sqlite_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: e56e584644e0c620916dd83ce7b2a95eb29e66bf2e642eb19a2ba31a49966450
# Do not edit it. Change the plan, then run `benchdog migrate compile` again.
# Add the same fields to the model accounts.User.
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("accounts", "0003_user_locale")]

    operations = [
        migrations.AddField(
            model_name="user",
            name="email_normalized",
            field=models.CharField(max_length=320, null=True),
        ),
        # The sync triggers: they keep the two sides equal for each write.
        migrations.RunSQL(
            sql=[
                "CREATE TRIGGER \"bdm_django_sqlite_normalize_email_ins_fwd\" AFTER INSERT ON \"accounts_user\" FOR EACH ROW WHEN (\"new\".\"email\" IS NOT NULL) AND (\"new\".\"email_normalized\" IS NULL) BEGIN UPDATE \"accounts_user\" SET \"email_normalized\" = lower(trim(\"email\")) WHERE \"id\" = \"new\".\"id\"; END",
                "CREATE TRIGGER \"bdm_django_sqlite_normalize_email_ins_rev\" AFTER INSERT ON \"accounts_user\" FOR EACH ROW WHEN (\"new\".\"email_normalized\" IS NOT NULL) AND (\"new\".\"email\" IS NULL) BEGIN UPDATE \"accounts_user\" SET \"email\" = \"email_normalized\" WHERE \"id\" = \"new\".\"id\"; END",
                "CREATE TRIGGER \"bdm_django_sqlite_normalize_email_upd_fwd\" AFTER UPDATE ON \"accounts_user\" FOR EACH ROW WHEN ((\"new\".\"email\" IS NOT \"old\".\"email\")) AND (NOT ((\"new\".\"email_normalized\" IS NOT \"old\".\"email_normalized\"))) AND ((\"new\".\"email\" IS NOT \"new\".\"email_normalized\")) BEGIN UPDATE \"accounts_user\" SET \"email_normalized\" = lower(trim(\"email\")) WHERE \"id\" = \"new\".\"id\"; END",
                "CREATE TRIGGER \"bdm_django_sqlite_normalize_email_upd_rev\" AFTER UPDATE ON \"accounts_user\" FOR EACH ROW WHEN ((\"new\".\"email_normalized\" IS NOT \"old\".\"email_normalized\")) AND (NOT ((\"new\".\"email\" IS NOT \"old\".\"email\"))) AND ((\"new\".\"email_normalized\" IS NOT lower(trim(\"new\".\"email\")))) BEGIN UPDATE \"accounts_user\" SET \"email\" = \"email_normalized\" WHERE \"id\" = \"new\".\"id\"; END",
            ],
            reverse_sql=[
                "DROP TRIGGER IF EXISTS \"bdm_django_sqlite_normalize_email_ins_fwd\"",
                "DROP TRIGGER IF EXISTS \"bdm_django_sqlite_normalize_email_ins_rev\"",
                "DROP TRIGGER IF EXISTS \"bdm_django_sqlite_normalize_email_upd_fwd\"",
                "DROP TRIGGER IF EXISTS \"bdm_django_sqlite_normalize_email_upd_rev\"",
            ],
        ),
    ]
