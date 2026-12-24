# Benchdog Migrate: django_trigger_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: 184381defe259ee3cfee0f000c2ca3ac8785ac9feb8e94efe077501f67fff460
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
                "CREATE OR REPLACE FUNCTION \"bdm_django_trigger_normalize_email_sync\"() RETURNS trigger AS $bdm$ BEGIN IF TG_OP = 'INSERT' THEN IF (\"new\".\"email\" IS NOT NULL) AND (\"new\".\"email_normalized\" IS NULL) THEN \"new\".\"email_normalized\" := lower(trim(\"new\".\"email\")); ELSIF (\"new\".\"email_normalized\" IS NOT NULL) AND (\"new\".\"email\" IS NULL) THEN \"new\".\"email\" := \"new\".\"email_normalized\"; END IF; ELSIF ((\"new\".\"email\" IS DISTINCT FROM \"old\".\"email\")) AND (NOT ((\"new\".\"email_normalized\" IS DISTINCT FROM \"old\".\"email_normalized\"))) AND ((\"new\".\"email\" IS DISTINCT FROM \"new\".\"email_normalized\")) THEN \"new\".\"email_normalized\" := lower(trim(\"new\".\"email\")); ELSIF ((\"new\".\"email_normalized\" IS DISTINCT FROM \"old\".\"email_normalized\")) AND (NOT ((\"new\".\"email\" IS DISTINCT FROM \"old\".\"email\"))) AND ((\"new\".\"email_normalized\" IS DISTINCT FROM lower(trim(\"new\".\"email\")))) THEN \"new\".\"email\" := \"new\".\"email_normalized\"; END IF; RETURN NEW; END $bdm$ LANGUAGE plpgsql",
                "CREATE TRIGGER \"bdm_django_trigger_normalize_email_sync\" BEFORE INSERT OR UPDATE ON \"accounts_user\" FOR EACH ROW EXECUTE FUNCTION \"bdm_django_trigger_normalize_email_sync\"()",
            ],
            reverse_sql=[
                "DROP TRIGGER IF EXISTS \"bdm_django_trigger_normalize_email_sync\" ON \"accounts_user\"",
                "DROP FUNCTION IF EXISTS \"bdm_django_trigger_normalize_email_sync\"()",
            ],
        ),
    ]
