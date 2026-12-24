# Benchdog Migrate: django_split_customer_name, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: 37d6a1e239840b497216a3509ee9674614ce3579f7d2094854f15530343889e4
# Do not edit it. Change the plan, then run `benchdog migrate compile` again.
# Add the same fields to the model shop.Customer.
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("shop", "0001_initial")]

    operations = [
        migrations.AddField(
            model_name="customer",
            name="first_name",
            field=models.TextField(null=True),
        ),
        migrations.AddField(
            model_name="customer",
            name="last_name",
            field=models.TextField(null=True),
        ),
    ]
