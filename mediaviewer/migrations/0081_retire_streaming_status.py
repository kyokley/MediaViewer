from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [("mediaviewer", "0080_usersettings_system_theme")]

    operations = [
        # Retire the model from Django state, but intentionally preserve the
        # existing table and its data for deployments that may still need them.
        migrations.SeparateDatabaseAndState(
            database_operations=[],
            state_operations=[migrations.DeleteModel(name="WaiterStatus")],
        ),
    ]
