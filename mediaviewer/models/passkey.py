from django.conf import settings
from django.db import models


class Passkey(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    rp_id = models.CharField(max_length=253)
    credential_id = models.CharField(max_length=1364)
    user_handle = models.BinaryField(max_length=64)
    public_key = models.BinaryField()
    sign_count = models.PositiveBigIntegerField()

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=("rp_id", "credential_id"), name="passkey_rp_credential_unique"
            )
        ]


class PasskeyChallenge(models.Model):
    challenge = models.CharField(max_length=86, primary_key=True)
    session_key = models.CharField(max_length=40)
    origin = models.CharField(max_length=300)
    # A user is set only for registration, which is authorized by a reset link.
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, null=True
    )
    expires_at = models.DateTimeField(db_index=True)
