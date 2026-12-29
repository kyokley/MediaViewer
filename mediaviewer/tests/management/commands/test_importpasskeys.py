import json
from stat import S_IMODE
from urllib.parse import urlsplit

import pytest
from django.contrib.auth.models import User
from django.core.management import call_command
from django.core.management.base import CommandError
from requests import Response

from mediaviewer.models import Passkey

ORIGIN = "https://media.example.com"
CREDENTIAL = {
    "descriptor": {"type": "public-key", "id": "Y3JlZGVudGlhbA"},
    "userId": "viewer",
    "userHandle": "bGVnYWN5LWhhbmRsZQ==",
    "publicKey": (
        "pQECAyYgASFYIPi4M0A+ZFeyOHEC9iMe6dVhFnmOZdgac3MRmfqVpZ0AIlggWZ"
        "+l6+5rOGckXAsJ8i+mvPm4YuRQYDTHiJhIauagX4Q="
    ),
    "signatureCounter": 7,
    "rpid": "media.example.com",
    "origin": ORIGIN,
}


@pytest.fixture
def passwordless_api(monkeypatch):
    monkeypatch.setenv("PASSWORDLESS_API_SECRET", "test:secret:placeholder")
    responses = {
        ("/users/list", ""): (200, {"values": [{"userId": "viewer"}]}),
        ("/credentials/list", "userId=viewer"): (200, {"values": [CREDENTIAL]}),
        ("/alias/list", "userId=viewer"): (200, {"values": [{"alias": "hashed"}]}),
        ("/auth-configs/list", ""): (200, {"configurations": []}),
        ("/authenticators/list", "isAllowed=true"): (403, {}),
        ("/authenticators/list", "isAllowed=false"): (403, {}),
    }

    def send(adapter, request, **kwargs):
        url = urlsplit(request.url)
        assert (url.scheme, url.netloc) == ("https", "v4.passwordless.dev")
        assert request.method == "GET"
        assert request.headers["ApiSecret"] == "test:secret:placeholder"
        status, body = responses[(url.path, url.query)]
        response = Response()
        response.status_code = status
        response._content = json.dumps(body).encode()
        return response

    monkeypatch.setattr("requests.adapters.HTTPAdapter.send", send)
    return responses


@pytest.mark.django_db
def test_live_import_without_export_file(tmp_path, passwordless_api, monkeypatch):
    user = User.objects.create_user("viewer")
    monkeypatch.chdir(tmp_path)
    for request in list(passwordless_api):
        if request[0] not in ("/users/list", "/credentials/list"):
            del passwordless_api[request]

    call_command("importpasskeys", "--origin", ORIGIN)

    assert Passkey.objects.get(user=user).sign_count == 7
    assert not list(tmp_path.iterdir())


@pytest.mark.django_db
def test_live_export_import_and_offline_replay(tmp_path, passwordless_api, monkeypatch):
    user = User.objects.create_user("viewer")
    output = tmp_path / "export.json"
    call_command("importpasskeys", "--origin", ORIGIN, "--output", str(output))

    dump = json.loads(output.read_text())
    assert dump["users"] == [{"userId": "viewer"}]
    assert dump["credentials"] == [CREDENTIAL]
    assert dump["aliases"]["viewer"] == {"values": [{"alias": "hashed"}]}
    assert dump["authConfigs"] == {"configurations": []}
    assert dump["authenticators"] == {"allowed": None, "blocked": None}
    assert S_IMODE(output.stat().st_mode) == 0o600

    passkey = Passkey.objects.get(user=user)
    assert bytes(passkey.user_handle) == b"legacy-handle"
    assert passkey.sign_count == 7
    Passkey.objects.filter(pk=passkey.pk).update(sign_count=12)

    monkeypatch.delenv("PASSWORDLESS_API_SECRET")
    passwordless_api.clear()
    call_command("importpasskeys", str(output), "--origin", ORIGIN)
    assert Passkey.objects.get(user=user).sign_count == 12


@pytest.mark.django_db
def test_failed_api_request_keeps_export_and_database_unwritten(
    tmp_path, passwordless_api
):
    User.objects.create_user("viewer")
    output = tmp_path / "export.json"
    passwordless_api[("/alias/list", "userId=viewer")] = (401, {})

    with pytest.raises(CommandError, match="/alias/list returned HTTP 401"):
        call_command("importpasskeys", "--origin", ORIGIN, "--output", str(output))

    assert not output.exists()
    assert not Passkey.objects.exists()
