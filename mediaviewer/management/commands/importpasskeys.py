import base64
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

import requests
from django.conf import settings
from django.contrib.auth.models import User
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from requests.adapters import HTTPAdapter
from urllib3.util import Retry
from webauthn.helpers import bytes_to_base64url, decode_credential_public_key
from webauthn.helpers.exceptions import WebAuthnException

from mediaviewer.models import Passkey

API_URL = "https://v4.passwordless.dev"
USER_LIST_LIMIT = 1000


def read_list(data, endpoint, *keys):
    if isinstance(data, dict):
        for key in keys:
            if key in data:
                data = data[key]
                break
    if not isinstance(data, list):
        raise CommandError(f"Expected a list in {endpoint}")
    return data


def api_get(session, endpoint, *, params=None, optional=False):
    try:
        response = session.get(
            API_URL + endpoint,
            params=params,
            timeout=settings.REQUEST_TIMEOUT,
            allow_redirects=False,
        )
    except requests.RequestException:
        raise CommandError(f"Request to Passwordless.dev {endpoint} failed") from None
    if optional and response.status_code == 403:
        return None
    if response.status_code != 200:
        raise CommandError(
            f"Passwordless.dev {endpoint} returned HTTP {response.status_code}"
        )
    try:
        data = response.json()
    except ValueError:
        raise CommandError(f"Invalid JSON from Passwordless.dev {endpoint}") from None
    if not isinstance(data, (dict, list)):
        raise CommandError(f"Unexpected response from Passwordless.dev {endpoint}")
    return data


def save_export(output, data):
    # Publish only a complete dump, with the temporary file's private permissions.
    with NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=output.parent, delete=False
    ) as dump:
        temporary_path = Path(dump.name)
        try:
            json.dump(data, dump, indent=2)
            dump.write("\n")
            dump.flush()
            os.link(temporary_path, output)
        finally:
            temporary_path.unlink()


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
    help = "Import Passwordless.dev passkeys into MediaViewer with an optional export"

    def add_arguments(self, parser):
        parser.add_argument(
            "export", nargs="?", type=Path, help="Trusted JSON export to import offline"
        )
        parser.add_argument(
            "--output",
            type=Path,
            help="Optionally save a full API export to a new JSON file",
        )
        parser.add_argument(
            "--user-ids",
            type=Path,
            help="File of additional Passwordless.dev user IDs, one per line",
        )
        parser.add_argument(
            "--origin",
            required=True,
            help="Browser origin used to register the passkeys",
        )

    def handle(self, *args, **options):
        origin = options["origin"]
        source, output = options["export"], options["output"]
        if source is not None and (
            output is not None or options["user_ids"] is not None
        ):
            raise CommandError("--output and --user-ids are only for live imports")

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
            if source is not None:
                data = json.loads(source.read_text(encoding="utf-8"))
            else:
                data = self.export_from_api(output, options["user_ids"])
                if output is not None:
                    save_export(output, data)
                    self.stdout.write(f"Saved Passwordless.dev export to {output}")
        except (OSError, ValueError) as exc:
            raise CommandError(str(exc)) from exc

        records = read_list(data, "the export", "credentials", "values")
        self.import_credentials(records, rp_id, origin)

    def export_from_api(self, output, user_ids_file):
        secret = os.environ.get("PASSWORDLESS_API_SECRET", "").strip()
        if not secret:
            raise CommandError("Set the PASSWORDLESS_API_SECRET environment variable")
        if output is not None and os.path.lexists(output):
            raise CommandError(f"Export file already exists: {output}")

        extra_ids = []
        if user_ids_file is not None:
            extra_ids = user_ids_file.read_text(encoding="utf-8").splitlines()

        retry = Retry(
            total=3,
            allowed_methods={"GET"},
            status_forcelist=(429, 500, 502, 503, 504),
            backoff_factor=1,
            raise_on_status=False,
        )
        with requests.Session() as session:
            session.headers["ApiSecret"] = secret
            session.mount(API_URL + "/", HTTPAdapter(max_retries=retry))
            users = read_list(
                api_get(session, "/users/list"), "/users/list", "values", "users"
            )
            user_ids = set()
            for user in users:
                user_id = user.get("userId") if isinstance(user, dict) else None
                if not isinstance(user_id, str) or not user_id:
                    raise CommandError("Invalid userId in Passwordless.dev /users/list")
                user_ids.add(user_id)

            if len(users) >= USER_LIST_LIMIT:
                self.stdout.write(
                    "Passwordless.dev returned its maximum user count. "
                    "Including local usernames and Django user IDs."
                )
                for pk, username in User.objects.values_list(
                    "pk", "username"
                ).iterator():
                    user_ids.update((str(pk), username))
            user_ids.update(line.strip() for line in extra_ids if line.strip())

            credentials = []
            aliases = {}
            for user_id in sorted(user_ids):
                params = {"userId": user_id}
                rows = read_list(
                    api_get(session, "/credentials/list", params=params),
                    "/credentials/list",
                    "values",
                    "credentials",
                )
                for row in rows:
                    if not isinstance(row, dict) or row.get("userId") != user_id:
                        raise CommandError(
                            "Credential userId does not match the requested user"
                        )
                credentials.extend(rows)
                if output is not None:
                    aliases[user_id] = api_get(session, "/alias/list", params=params)

            if output is None:
                return {"credentials": credentials}
            return {
                "users": users,
                "credentials": credentials,
                "aliases": aliases,
                "authConfigs": api_get(session, "/auth-configs/list"),
                "authenticators": {
                    key: api_get(
                        session,
                        "/authenticators/list",
                        params={"isAllowed": allowed},
                        optional=True,
                    )
                    for key, allowed in (("allowed", "true"), ("blocked", "false"))
                },
            }

    def import_credentials(self, records, rp_id, origin):
        imported = 0
        with transaction.atomic():
            for index, record in enumerate(records, start=1):
                try:
                    if record["rpid"] != rp_id or record["origin"] != origin:
                        self.stderr.write(
                            "Credential does not match the requested RP ID and origin"
                        )
                        continue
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
