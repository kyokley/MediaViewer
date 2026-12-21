import json
from datetime import timedelta
from types import SimpleNamespace

import pytest
from django.contrib.auth.models import User
from django.contrib.auth.tokens import default_token_generator
from django.contrib.auth.views import INTERNAL_RESET_SESSION_TOKEN
from django.test import Client
from django.urls import reverse
from django.utils import timezone
from django.utils.http import urlsafe_base64_encode
from webauthn.helpers import bytes_to_base64url

from mediaviewer.models import LoginEvent, Passkey, PasskeyChallenge, UserSettings


@pytest.fixture
def passkey_user(db):
    user = User.objects.create_user("viewer", email="viewer@example.com")
    UserSettings.create_user_setting(user, can_login=True)
    return user


def address(name, **kwargs):
    return reverse(f"mediaviewer:passkey-{name}", kwargs=kwargs)


def assertion(challenge, handle=b"legacy-handle"):
    client_data = {
        "type": "webauthn.get",
        "challenge": challenge,
        "origin": "http://testserver",
    }
    credential_id = bytes_to_base64url(b"credential-id")
    return {
        "credential": {
            "id": credential_id,
            "rawId": credential_id,
            "type": "public-key",
            "response": {
                "clientDataJSON": bytes_to_base64url(json.dumps(client_data).encode()),
                "authenticatorData": "AA",
                "signature": "AA",
                "userHandle": bytes_to_base64url(handle),
            },
        }
    }


def test_registration_options_require_the_target_users_reset_link(client, passkey_user):
    uid = urlsafe_base64_encode(str(passkey_user.pk).encode())
    url = address("registration-options", uidb64=uid)
    assert client.get(url).status_code == 405
    assert client.post(url).status_code == 403

    session = client.session
    session[INTERNAL_RESET_SESSION_TOKEN] = default_token_generator.make_token(
        passkey_user
    )
    session.save()
    assert (
        client.post(address("registration-options", uidb64="OTk5")).status_code == 403
    )

    response = client.post(url)
    assert response.status_code == 200
    options = response.json()
    assert options["rp"]["id"] == "testserver"
    assert options["user"]["id"] == uid
    assert options["authenticatorSelection"]["residentKey"] == "required"
    assert PasskeyChallenge.objects.get(pk=options["challenge"]).user == passkey_user


@pytest.mark.django_db
def test_passkey_options_require_csrf():
    client = Client(enforce_csrf_checks=True)
    assert client.post(address("authentication-options")).status_code == 403


@pytest.mark.parametrize(
    "setup_page", ["password_create_confirm", "password_reset_confirm"]
)
def test_setup_link_can_still_set_a_password(passkey_user, setup_page):
    client = Client(enforce_csrf_checks=True)
    uid = urlsafe_base64_encode(str(passkey_user.pk).encode())
    setup = reverse(
        f"mediaviewer:{setup_page}",
        kwargs={
            "uidb64": uid,
            "token": default_token_generator.make_token(passkey_user),
        },
    )
    response = client.get(setup, follow=True)
    action = reverse("mediaviewer:change-password", kwargs={"uidb64": uid})
    assert f'action="{action}"'.encode() in response.content
    response = client.post(
        action,
        {"password": "A new password for testing."},
        content_type="application/json",
        headers={"X-CSRFToken": client.cookies["csrftoken"].value},
    )
    assert response.json()["redirect"] == reverse("mediaviewer:signin")
    passkey_user.refresh_from_db()
    assert passkey_user.check_password("A new password for testing.")


@pytest.mark.parametrize(
    "invalid", ["session", "expiry", "handle", "disabled", "inactive"]
)
def test_invalid_assertions_do_not_sign_in(client, passkey_user, mocker, invalid):
    Passkey.objects.create(
        user=passkey_user,
        rp_id="testserver",
        credential_id=bytes_to_base64url(b"credential-id"),
        user_handle=b"legacy-handle",
        public_key=b"public-key",
        sign_count=2,
    )
    verify = mocker.patch(
        "mediaviewer.views.passkeys.verify_authentication_response",
        return_value=SimpleNamespace(new_sign_count=3),
    )
    options = client.post(address("authentication-options")).json()
    if invalid == "session":
        client = Client()
    elif invalid == "expiry":
        PasskeyChallenge.objects.filter(pk=options["challenge"]).update(
            expires_at=timezone.now() - timedelta(seconds=1)
        )
    elif invalid == "disabled":
        UserSettings.objects.filter(user=passkey_user).update(can_login=False)
    elif invalid == "inactive":
        User.objects.filter(pk=passkey_user.pk).update(is_active=False)
    handle = b"unrecognized" if invalid == "handle" else b"legacy-handle"
    response = client.post(
        address("authenticate"),
        assertion(options["challenge"], handle),
        content_type="application/json",
    )
    assert response.status_code == 400
    assert "_auth_user_id" not in client.session
    assert Passkey.objects.get().sign_count == 2
    if invalid in {"session", "expiry", "handle"}:
        verify.assert_not_called()


def test_verified_assertion_starts_session_and_is_consumed(
    client, passkey_user, mocker
):
    passkey = Passkey.objects.create(
        user=passkey_user,
        rp_id="testserver",
        credential_id=bytes_to_base64url(b"credential-id"),
        user_handle=b"legacy-handle",
        public_key=b"public-key",
        sign_count=2,
    )
    verify = mocker.patch(
        "mediaviewer.views.passkeys.verify_authentication_response",
        return_value=SimpleNamespace(new_sign_count=3),
    )
    options = client.post(address("authentication-options")).json()
    assert options["allowCredentials"] == []
    payload = assertion(options["challenge"])
    payload["next"] = "https://example.org/"
    response = client.post(
        address("authenticate"), payload, content_type="application/json"
    )
    assert response.json() == {"redirect": reverse("mediaviewer:home")}
    assert client.session["_auth_user_id"] == str(passkey_user.pk)
    assert LoginEvent.objects.filter(user=passkey_user).count() == 1
    passkey.refresh_from_db()
    assert passkey.sign_count == 3
    assert not PasskeyChallenge.objects.filter(pk=options["challenge"]).exists()
    assert (
        client.post(
            address("authenticate"), payload, content_type="application/json"
        ).status_code
        == 400
    )
    verify.assert_called_once()
