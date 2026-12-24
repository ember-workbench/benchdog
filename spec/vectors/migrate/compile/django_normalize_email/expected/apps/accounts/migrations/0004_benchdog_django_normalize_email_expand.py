# Benchdog Migrate: django_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: bab2e2c47ab2db8d5596f07854cb046eed004e5cf62f8c0b120088ca45b60842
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
    ]
