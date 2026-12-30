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

    @property
    def credential_id_prefix(self):
        return self.credential_id[:4]

    def __str__(self):
        return (
            f"<Passkey id={self.pk} user_id={self.user_id} rp_id={self.rp_id!r} "
            f"credential_id_prefix={self.credential_id_prefix!r}>"
        )

    def __repr__(self):
        return str(self)


class PasskeyChallenge(models.Model):
    challenge = models.CharField(max_length=86, primary_key=True)
    session_key = models.CharField(max_length=40)
    origin = models.CharField(max_length=300)
    # A user is set only for registration, which is authorized by a reset link.
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, null=True
    )
    expires_at = models.DateTimeField(db_index=True)

    def __str__(self):
        return (
            f"<PasskeyChallenge user_id={self.user_id} origin={self.origin!r} "
            f"expires_at={self.expires_at}>"
        )

    def __repr__(self):
        return str(self)
