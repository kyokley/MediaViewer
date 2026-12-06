import pytest
from django.contrib.auth import BACKEND_SESSION_KEY, HASH_SESSION_KEY, SESSION_KEY
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.urls import reverse


@pytest.mark.django_db(transaction=True)
def test_retirement_migration_drops_status_table_and_reverses_with_empty_table():
    executor = MigrationExecutor(connection)
    before = ("mediaviewer", "0080_usersettings_system_theme")
    retired = ("mediaviewer", "0081_retire_streaming_status")
    latest = executor.loader.graph.leaf_nodes()

    try:
        executor.migrate([before])
        historical_model = executor.loader.project_state([before]).apps.get_model(
            "mediaviewer", "WaiterStatus"
        )
        historical_model.objects.create(status=True, failureReason="obsolete")

        executor = MigrationExecutor(connection)
        executor.migrate([retired])
        with connection.cursor() as cursor:
            tables = connection.introspection.table_names(cursor)

        assert "waiterstatus" not in tables
        with pytest.raises(LookupError):
            executor.loader.project_state([retired]).apps.get_model(
                "mediaviewer", "WaiterStatus"
            )

        executor = MigrationExecutor(connection)
        executor.migrate([before])
        restored_model = executor.loader.project_state([before]).apps.get_model(
            "mediaviewer", "WaiterStatus"
        )
        assert not restored_model.objects.exists()
    finally:
        MigrationExecutor(connection).migrate(latest)


@pytest.mark.django_db
def test_only_database_auth_backend_is_configured(settings):
    assert settings.AUTHENTICATION_BACKENDS == [
        "django.contrib.auth.backends.ModelBackend"
    ]


@pytest.mark.django_db
def test_session_from_retired_backend_is_anonymous_not_an_import_error(client, db):
    session = client.session
    session[SESSION_KEY] = "1"
    session[BACKEND_SESSION_KEY] = (
        "mediaviewer.authenticators.WaiterSettingsAuthBackend"
    )
    session[HASH_SESSION_KEY] = ""
    session.save()

    response = client.get(reverse("mediaviewer:api:migrations-remaining-files"))

    assert response.status_code in (401, 403)
