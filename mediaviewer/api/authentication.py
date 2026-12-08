from django.contrib.auth.models import User
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed


class ApiKeyAuthentication(BaseAuthentication):
    """Authenticate a raw API-Key header without creating a Django session."""

    def authenticate_header(self, request):
        return "API-Key"

    def authenticate(self, request):
        api_key = request.META.get("HTTP_API_KEY")
        if api_key is None:
            return None

        api_key = api_key.strip()
        if not api_key:
            raise AuthenticationFailed("Invalid API key.")

        user = User.objects.filter(apikey__key__iexact=api_key).first()
        if user is None or not user.is_active:
            raise AuthenticationFailed("Invalid API key.")

        return user, api_key
