import base64
import json
from pathlib import Path
from urllib.parse import urlsplit

from django.contrib.auth.models import User
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from webauthn.helpers import bytes_to_base64url, decode_credential_public_key
from webauthn.helpers.exceptions import WebAuthnException

from mediaviewer.models import Passkey


def decode_bytes(value):
    if not isinstance(value, str):
        raise ValueError("Expected a base64 string")
    return base64.b64decode(
        value + "=" * (-len(value) % 4), altchars=b"-_", validate=True
    )


def exported_user(user_id):
    if not isinstance(user_id, str) or not user_id:
        raise ValueError("Invalid userId")
    try:
        return User.objects.get(username__iexact=user_id)
    except User.DoesNotExist:
        # Early registrations could use the Django user ID.
        if user_id.isascii() and user_id.isdecimal() and len(user_id) <= 19:
            return User.objects.get(pk=int(user_id))
        raise


class Command(BaseCommand):
    help = "Import a trusted Passwordless.dev credential export into MediaViewer"

    def add_arguments(self, parser):
        parser.add_argument("export", type=Path)
        parser.add_argument(
            "--origin",
            required=True,
            help="Browser origin used to register the passkeys",
        )

    def handle(self, *args, **options):
        origin = options["origin"]
        try:
            url = urlsplit(origin)
            rp_id = url.hostname
            if (
                url.scheme not in ("https", "http")
                or not rp_id
                or url.username is not None
                or origin != f"{url.scheme}://{url.netloc}"
            ):
                raise ValueError("Expected an origin with no path")
            records = json.loads(options["export"].read_text(encoding="utf-8"))
            if isinstance(records, dict):
                records = records.get("values")
            if not isinstance(records, list):
                raise ValueError(
                    "Expected a credential list or an object with a values list"
                )
        except (OSError, ValueError) as exc:
            raise CommandError(str(exc)) from exc

        imported = 0
        with transaction.atomic():
            for index, record in enumerate(records, start=1):
                try:
                    if record["rpid"] != rp_id or record["origin"] != origin:
                        raise ValueError(
                            "Credential does not match the requested RP ID and origin"
                        )
                    descriptor = record["descriptor"]
                    if descriptor["type"] != "public-key":
                        raise ValueError("Expected a public-key credential")
                    credential_id = decode_bytes(descriptor["id"])
                    user_handle = decode_bytes(record["userHandle"])
                    public_key = decode_bytes(record["publicKey"])
                    decode_credential_public_key(public_key)
                    sign_count = record["signatureCounter"]
                    if (
                        not 1 <= len(credential_id) <= 1023
                        or not 1 <= len(user_handle) <= 64
                        or type(sign_count) is not int
                        or not 0 <= sign_count < 2**32
                    ):
                        raise ValueError(
                            "Invalid credential ID, user handle, or signature counter"
                        )

                    user = exported_user(record["userId"])
                    passkey, created = Passkey.objects.get_or_create(
                        rp_id=rp_id,
                        credential_id=bytes_to_base64url(credential_id),
                        defaults={
                            "user": user,
                            "user_handle": user_handle,
                            "public_key": public_key,
                            "sign_count": sign_count,
                        },
                    )
                    if (
                        passkey.user_id != user.pk
                        or bytes(passkey.user_handle) != user_handle
                        or bytes(passkey.public_key) != public_key
                    ):
                        raise ValueError(
                            "Credential conflicts with an existing passkey"
                        )
                    imported += created
                except (
                    KeyError,
                    TypeError,
                    ValueError,
                    WebAuthnException,
                    User.DoesNotExist,
                    User.MultipleObjectsReturned,
                ) as exc:
                    raise CommandError(
                        f"Invalid credential at export row {index}: {exc}"
                    ) from exc

        self.stdout.write(
            f"Imported {imported} passkey(s); {len(records) - imported} already present."
        )
