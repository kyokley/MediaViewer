import base64

import pytest
from rest_framework.response import Response

from mediaviewer.api.media_file_viewset import MediaFileViewSet
from mediaviewer.api.media_path_viewset import (
    MovieMediaPathViewSet,
    TVMediaPathViewSet,
)
from mediaviewer.api.movie_viewset import MovieViewSet
from mediaviewer.api.tv_viewset import TVViewSet
from mediaviewer.models.apikey import ApiKey


@pytest.mark.django_db
@pytest.mark.parametrize(
    "url",
    (
        "/mediaviewer/api/tv/",
        "/mediaviewer/api/movie/",
        "/mediaviewer/api/tvmediapath/",
        "/mediaviewer/api/moviemediapath/",
        "/mediaviewer/api/mediafile/",
    ),
)
def test_active_nonstaff_api_key_can_read_converter_endpoints(client, create_user, url):
    user = create_user(is_staff=False)
    api_key = ApiKey.objects.create(user=user)

    response = client.get(url, HTTP_API_KEY=f"  {api_key.key.upper()}  ")

    assert response.status_code == 200
    assert "_auth_user_id" not in client.session


@pytest.mark.parametrize(
    "viewset, endpoint, action, method",
    (
        (TVViewSet, "tv", "create", "post"),
        (TVViewSet, "tv", "update", "put"),
        (MovieViewSet, "movie", "create", "post"),
        (MovieViewSet, "movie", "update", "put"),
        (TVMediaPathViewSet, "tvmediapath", "create", "post"),
        (TVMediaPathViewSet, "tvmediapath", "update", "put"),
        (MovieMediaPathViewSet, "moviemediapath", "create", "post"),
        (MovieMediaPathViewSet, "moviemediapath", "update", "put"),
        (MediaFileViewSet, "mediafile", "create", "post"),
        (MediaFileViewSet, "mediafile", "update", "put"),
    ),
)
@pytest.mark.django_db
def test_only_staff_api_keys_reach_converter_write_handlers(
    client, create_user, mocker, viewset, endpoint, action, method
):
    handler = mocker.patch.object(
        viewset, action, autospec=True, return_value=Response({"handled": True})
    )
    staff = create_user(username="staff_writer", is_staff=True)
    staff_key = ApiKey.objects.create(user=staff)
    nonstaff = create_user(username="nonstaff_writer", is_staff=False)
    nonstaff_key = ApiKey.objects.create(user=nonstaff)
    url = f"/mediaviewer/api/{endpoint}/"
    if method == "put":
        url += "987654/"

    request = getattr(client, method)
    denied = request(url, {}, HTTP_API_KEY=nonstaff_key.key)
    assert denied.status_code == 403
    handler.assert_not_called()

    accepted = request(url, {}, HTTP_API_KEY=staff_key.key)
    assert accepted.status_code == 200
    assert accepted.json() == {"handled": True}
    handler.assert_called_once()
    assert "_auth_user_id" not in client.session


@pytest.mark.django_db
@pytest.mark.parametrize(
    "headers",
    (
        {},
        {"HTTP_API_KEY": ""},
        {"HTTP_API_KEY": "   "},
        {"HTTP_API_KEY": "not-a-valid-key"},
    ),
)
def test_missing_blank_or_invalid_api_key_is_rejected(client, headers):
    response = client.get("/mediaviewer/api/mediafile/", **headers)

    assert response.status_code == 401
    assert response["WWW-Authenticate"] == "API-Key"


@pytest.mark.django_db
def test_inactive_api_key_is_rejected(client, create_user):
    user = create_user(is_staff=True)
    api_key = ApiKey.objects.create(user=user)
    user.is_active = False
    user.save()

    response = client.get("/mediaviewer/api/mediafile/", HTTP_API_KEY=api_key.key)

    assert response.status_code == 401


@pytest.mark.django_db
def test_infer_scrapers_allows_staff_api_key_for_get_and_post(
    client, create_user, mocker
):
    user = create_user(is_staff=True)
    api_key = ApiKey.objects.create(user=user)
    infer_tv = mocker.patch(
        "mediaviewer.models.filenamescrapeformat.FilenameScrapeFormat.tv_for_filename",
        return_value=None,
    )
    infer_missing = mocker.patch(
        "mediaviewer.models.mediafile.MediaFile.objects.infer_missing_scrapers"
    )

    response = client.get(
        "/mediaviewer/api/inferscrapers/?title=Example",
        HTTP_API_KEY=api_key.key,
    )
    assert response.status_code == 200
    assert response.json() == {"path": ""}
    infer_tv.assert_called_once_with("Example")

    response = client.post(
        "/mediaviewer/api/inferscrapers/",
        HTTP_API_KEY=api_key.key,
    )
    assert response.status_code == 200
    assert response.json() == {"success": True}
    infer_missing.assert_called_once()
    assert "_auth_user_id" not in client.session


@pytest.mark.django_db
def test_infer_scrapers_remains_staff_only_for_api_key(client, create_user, mocker):
    user = create_user(is_staff=False)
    api_key = ApiKey.objects.create(user=user)
    infer = mocker.patch(
        "mediaviewer.models.filenamescrapeformat.FilenameScrapeFormat.tv_for_filename"
    )

    response = client.get(
        "/mediaviewer/api/inferscrapers/?title=Example",
        HTTP_API_KEY=api_key.key,
    )

    assert response.status_code == 403
    infer.assert_not_called()


@pytest.mark.django_db
def test_existing_session_authentication_still_works(client, create_user):
    user = create_user(is_staff=False)
    client.force_login(user)

    response = client.get("/mediaviewer/api/mediafile/")

    assert response.status_code == 200


@pytest.mark.django_db
def test_existing_basic_authentication_still_works(client, create_user):
    user = create_user(username="basic_auth_user", is_staff=False)
    user.set_password("api-test-password")
    user.save()
    credentials = base64.b64encode(b"basic_auth_user:api-test-password").decode()

    response = client.get(
        "/mediaviewer/api/mediafile/",
        HTTP_AUTHORIZATION=f"Basic {credentials}",
    )

    assert response.status_code == 200


@pytest.mark.django_db
def test_invalid_api_key_rejects_even_with_valid_session(client, create_user):
    user = create_user(is_staff=True)
    client.force_login(user)

    response = client.get("/mediaviewer/api/mediafile/", HTTP_API_KEY="invalid-key")

    assert response.status_code == 401
