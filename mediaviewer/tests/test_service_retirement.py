import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor


@pytest.mark.django_db(transaction=True)
def test_retirement_migration_preserves_waiter_table_and_data():
    executor = MigrationExecutor(connection)
    before = ("mediaviewer", "0080_usersettings_system_theme")
    retired = ("mediaviewer", "0081_retire_streaming_status")
    latest = executor.loader.graph.leaf_nodes()

    try:
        executor.migrate([before])
        historical_model = executor.loader.project_state([before]).apps.get_model(
            "mediaviewer", "WaiterStatus"
        )
        row = historical_model.objects.create(status=True, failureReason="retained")
        row_pk = row.pk

        executor = MigrationExecutor(connection)
        executor.migrate([retired])
        with connection.cursor() as cursor:
            tables = connection.introspection.table_names(cursor)
            cursor.execute(
                "SELECT status, failurereason FROM waiterstatus WHERE id = %s",
                [row_pk],
            )
            preserved = cursor.fetchone()

        assert "waiterstatus" in tables
        assert preserved == (True, "retained")
        with pytest.raises(LookupError):
            executor.loader.project_state([retired]).apps.get_model(
                "mediaviewer", "WaiterStatus"
            )

        executor = MigrationExecutor(connection)
        executor.migrate([before])
        restored_model = executor.loader.project_state([before]).apps.get_model(
            "mediaviewer", "WaiterStatus"
        )
        restored = restored_model.objects.get(pk=row_pk)
        assert restored.status is True
        assert restored.failureReason == "retained"
    finally:
        MigrationExecutor(connection).migrate(latest)
