# Benchdog Migrate: django_mysql_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: 92069dffad0da199e882631cb03ff59f99ed6a620a2b8a78da58a8d7c526fd85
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
                "CREATE TRIGGER `bdm_django_mysql_normalize_email_ins` BEFORE INSERT ON `accounts_user` FOR EACH ROW BEGIN IF (`new`.`email` IS NOT NULL) AND (`new`.`email_normalized` IS NULL) THEN SET `new`.`email_normalized` = lower(trim(`new`.`email`)); ELSEIF (`new`.`email_normalized` IS NOT NULL) AND (`new`.`email` IS NULL) THEN SET `new`.`email` = `new`.`email_normalized`; END IF; END",
                "CREATE TRIGGER `bdm_django_mysql_normalize_email_upd` BEFORE UPDATE ON `accounts_user` FOR EACH ROW BEGIN IF ((NOT (`new`.`email` <=> `old`.`email`))) AND (NOT ((NOT (`new`.`email_normalized` <=> `old`.`email_normalized`)))) AND ((NOT (`new`.`email` <=> `new`.`email_normalized`))) THEN SET `new`.`email_normalized` = lower(trim(`new`.`email`)); ELSEIF ((NOT (`new`.`email_normalized` <=> `old`.`email_normalized`))) AND (NOT ((NOT (`new`.`email` <=> `old`.`email`)))) AND ((NOT (`new`.`email_normalized` <=> lower(trim(`new`.`email`))))) THEN SET `new`.`email` = `new`.`email_normalized`; END IF; END",
            ],
            reverse_sql=[
                "DROP TRIGGER IF EXISTS `bdm_django_mysql_normalize_email_ins`",
                "DROP TRIGGER IF EXISTS `bdm_django_mysql_normalize_email_upd`",
            ],
        ),
    ]
