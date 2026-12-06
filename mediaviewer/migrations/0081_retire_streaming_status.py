from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [("mediaviewer", "0080_usersettings_system_theme")]

    operations = [migrations.DeleteModel(name="WaiterStatus")]
