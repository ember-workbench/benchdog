from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("accounts", "0002_user_display_name")]

    operations = [
        migrations.AddField(
            model_name="user",
            name="locale",
            field=models.CharField(max_length=16, default="en"),
        ),
    ]
