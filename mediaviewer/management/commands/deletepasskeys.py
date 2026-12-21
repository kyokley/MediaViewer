from django.contrib.auth.models import User
from django.core.management.base import BaseCommand, CommandError

from mediaviewer.models import Passkey


class Command(BaseCommand):
    help = "Delete all locally stored passkeys for a MediaViewer user"

    def add_arguments(self, parser):
        parser.add_argument("user", metavar="USER", help="User ID, username, or email")

    def handle(self, *args, **options):
        identifier = options["user"]
        try:
            user = self.get_user(identifier)
        except User.MultipleObjectsReturned as exc:
            raise CommandError("More than one user matches that identifier.") from exc
        if user is None:
            raise CommandError("No user matches that identifier.")

        deleted, _ = Passkey.objects.filter(user=user).delete()
        self.stdout.write(f"Deleted {deleted} passkey(s) for {user.username}.")

    def get_user(self, identifier):
        if identifier.isascii() and identifier.isdecimal() and len(identifier) <= 19:
            user = User.objects.filter(pk=int(identifier)).first()
            if user is not None:
                return user
        try:
            return User.objects.get(username=identifier)
        except User.DoesNotExist:
            try:
                return User.objects.get(email__iexact=identifier)
            except User.DoesNotExist:
                return None
