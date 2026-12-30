import json
from datetime import timedelta
from urllib.parse import urlsplit

from django.contrib.auth import login
from django.contrib.auth.models import User
from django.contrib.auth.signals import user_login_failed
from django.db import transaction
from django.http import JsonResponse
from django.urls import reverse
from django.utils import timezone
from django.utils.http import url_has_allowed_host_and_scheme
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_POST
from webauthn import (
    base64url_to_bytes,
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import (
    bytes_to_base64url,
    parse_authentication_credential_json,
    parse_client_data_json,
    parse_registration_credential_json,
)
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from mediaviewer.models import LoginEvent, Passkey, PasskeyChallenge
from mediaviewer.views.signin import reset_link_user

CHALLENGE_LIFETIME = timedelta(minutes=5)
CHALLENGE_TIMEOUT_MS = int(CHALLENGE_LIFETIME.total_seconds() * 1000)


def relying_party(request):
    url = urlsplit(request.build_absolute_uri("/"))
    rp_id = url.hostname
    host = f"[{rp_id}]" if ":" in rp_id else rp_id
    default_port = 443 if request.is_secure() else 80
    if url.port is not None and url.port != default_port:
        host = f"{host}:{url.port}"
    return rp_id, f"{url.scheme}://{host}"


def registration_user(request, uidb64):
    user = reset_link_user(request, uidb64)
    if user and user.is_active:
        settings = user.settings()
        if settings and settings.can_login:
            return user
    return None


def store_challenge(request, origin, options, user=None):
    if not request.session.session_key:
        request.session.create()
    now = timezone.now()
    PasskeyChallenge.objects.filter(expires_at__lte=now).delete()
    PasskeyChallenge.objects.create(
        challenge=bytes_to_base64url(options.challenge),
        session_key=request.session.session_key,
        origin=origin,
        user=user,
        expires_at=now + CHALLENGE_LIFETIME,
    )
    return JsonResponse(json.loads(options_to_json(options)))


def consume_challenge(request, origin, client_data, user=None):
    # A conditional delete lets only one request use the challenge, even across workers.
    challenge = parse_client_data_json(client_data)
    if challenge.cross_origin or not request.session.session_key:
        raise ValueError("Invalid ceremony context")
    deleted, _ = PasskeyChallenge.objects.filter(
        challenge=bytes_to_base64url(challenge.challenge),
        session_key=request.session.session_key,
        origin=origin,
        user=user,
        expires_at__gt=timezone.now(),
    ).delete()
    if not deleted:
        raise ValueError("Invalid or expired challenge")
    return challenge.challenge


@require_POST
@never_cache
def registration_options(request, uidb64):
    user = registration_user(request, uidb64)
    if user is None:
        return JsonResponse(
            {"error": "This setup link is no longer valid."}, status=403
        )

    rp_id, origin = relying_party(request)
    existing_passkeys = Passkey.objects.filter(user=user, rp_id=rp_id)
    options = generate_registration_options(
        rp_id=rp_id,
        rp_name="MediaViewer",
        user_id=str(user.pk).encode(),
        user_name=user.username,
        timeout=CHALLENGE_TIMEOUT_MS,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=[
            PublicKeyCredentialDescriptor(id=base64url_to_bytes(credential_id))
            for credential_id in existing_passkeys.values_list(
                "credential_id", flat=True
            )
        ],
    )
    return store_challenge(request, origin, options, user)


@require_POST
@never_cache
def register(request, uidb64):
    user = registration_user(request, uidb64)
    if user is None:
        return JsonResponse(
            {"error": "This setup link is no longer valid."}, status=403
        )

    rp_id, origin = relying_party(request)
    try:
        credential = parse_registration_credential_json(request.body.decode())
        challenge = consume_challenge(
            request, origin, credential.response.client_data_json, user
        )
        verified = verify_registration_response(
            credential=credential,
            expected_challenge=challenge,
            expected_rp_id=rp_id,
            expected_origin=origin,
            require_user_verification=True,
        )
        if not 1 <= len(verified.credential_id) <= 1023:
            raise ValueError("Invalid credential ID")
    except (WebAuthnException, ValueError, TypeError):
        return JsonResponse(
            {"error": "Could not register this passkey. Try again."}, status=400
        )

    _, created = Passkey.objects.get_or_create(
        rp_id=rp_id,
        credential_id=bytes_to_base64url(verified.credential_id),
        defaults={
            "user": user,
            "user_handle": str(user.pk).encode(),
            "public_key": verified.credential_public_key,
            "sign_count": verified.sign_count,
        },
    )
    if not created:
        return JsonResponse(
            {"error": "This passkey is already registered."}, status=409
        )

    return JsonResponse({"redirect": reverse("mediaviewer:passkey-complete")})


@require_POST
@never_cache
def authentication_options(request):
    rp_id, origin = relying_party(request)
    options = generate_authentication_options(
        rp_id=rp_id,
        timeout=CHALLENGE_TIMEOUT_MS,
        user_verification=UserVerificationRequirement.REQUIRED,
    )
    return store_challenge(request, origin, options)


@require_POST
@never_cache
def authenticate(request):
    rp_id, origin = relying_party(request)
    try:
        data = json.loads(request.body)
        if not isinstance(data, dict):
            raise ValueError("Invalid request")
        credential = parse_authentication_credential_json(data.get("credential"))
        challenge = consume_challenge(
            request, origin, credential.response.client_data_json
        )
        if not 1 <= len(credential.raw_id) <= 1023:
            raise ValueError("Invalid credential ID")
        with transaction.atomic():
            passkey = Passkey.objects.select_for_update().get(
                rp_id=rp_id, credential_id=bytes_to_base64url(credential.raw_id)
            )
            if credential.response.user_handle != bytes(passkey.user_handle):
                raise ValueError("Invalid user handle")
            verified = verify_authentication_response(
                credential=credential,
                expected_challenge=challenge,
                expected_rp_id=rp_id,
                expected_origin=origin,
                credential_public_key=bytes(passkey.public_key),
                credential_current_sign_count=passkey.sign_count,
                require_user_verification=True,
            )
            user = passkey.user
            settings = user.settings()
            if not user.is_active or not settings or not settings.can_login:
                raise ValueError("User cannot sign in")
            passkey.sign_count = verified.new_sign_count
            passkey.save(update_fields=["sign_count"])
    except (Passkey.DoesNotExist, WebAuthnException, ValueError, TypeError):
        user_login_failed.send(sender=User, credentials={}, request=request)
        return JsonResponse(
            {
                "error": "Could not sign in with this passkey. Try again or use your email."
            },
            status=400,
        )

    login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    LoginEvent.new(user)
    request.session["theme"] = settings.theme
    destination = data.get("next")
    if not user.email or settings.force_password_change:
        destination = reverse("mediaviewer:settings")
    elif not isinstance(destination, str) or not url_has_allowed_host_and_scheme(
        destination,
        allowed_hosts={request.get_host()},
        require_https=request.is_secure(),
    ):
        destination = reverse("mediaviewer:home")
    return JsonResponse({"redirect": destination})
