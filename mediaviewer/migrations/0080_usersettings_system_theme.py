from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("mediaviewer", "0079_skip_unavailable_movie_source")]

    operations = [
        migrations.AlterField(
            model_name="usersettings",
            name="theme",
            field=models.CharField(
                choices=[
                    ("dark", "Dark"),
                    ("light", "Light"),
                    ("system", "System"),
                ],
                default="dark",
                max_length=32,
            ),
        ),
    ]
