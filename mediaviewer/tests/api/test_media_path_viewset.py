import pytest
from django.urls import reverse

from mediaviewer.models import MediaPath
from mediaviewer.models.tvdbconfiguration import tvdbConfig


@pytest.mark.django_db
def test_register_b2_tv_path_without_poster_artwork(client, create_user, mocker):
    client.force_login(create_user(is_staff=True))
    metadata = {
        "id": 4242,
        "name": "Show Without Artwork",
        "overview": "Series metadata remains available.",
        "poster_path": None,
    }
    mocker.patch(
        "mediaviewer.models.poster.getJSONData",
        side_effect=lambda url: (
            {"results": [metadata]} if "/search/tv?" in url else metadata
        ),
    )
    mocker.patch("mediaviewer.models.poster._get_cast_data", return_value={})
    mocker.patch("mediaviewer.models.poster._get_extended_info", return_value={})
    mocker.patch("mediaviewer.models.poster.getTVDBEpisodeInfo", return_value=metadata)
    mocker.patch.object(tvdbConfig, "url", "https://image.tmdb.org/t/p/")
    mocker.patch.object(tvdbConfig, "poster_size", "w500")
    image_get = mocker.patch("mediaviewer.models.poster.requests.get")
    path = "b2://migration-fixtures/tv/Show Without Artwork/"

    response = client.post(
        reverse("mediaviewer:api:tvmediapath-list"), data={"path": path}
    )

    assert response.status_code == 200, response.content
    media_path = MediaPath.objects.get(pk=response.json()["pk"])
    assert media_path._path == path
    poster = media_path.tv._poster
    assert poster.tmdb == "4242"
    assert poster.plot == metadata["overview"]
    assert not poster.image
    image_get.assert_not_called()


@pytest.mark.django_db
@pytest.mark.parametrize("is_staff", (True, False))
@pytest.mark.parametrize("use_tv", (True, False))
class TestMediaPath:
    @pytest.fixture(autouse=True)
    def setUp(self, client, create_tv, create_movie, create_user):
        self.client = client
        self.user = create_user(is_staff=True)
        self.non_staff_user = create_user(is_staff=False)

        self.tv = create_tv()
        self.movie = create_movie()

    def test_detail(self, is_staff, use_tv):
        if not is_staff:
            self.client.force_login(self.non_staff_user)
        else:
            self.client.force_login(self.user)

        if use_tv:
            ref_media = self.tv
        else:
            ref_media = self.movie

        url = reverse(
            f"mediaviewer:api:{'tv' if use_tv else 'movie'}mediapath-detail",
            args=[ref_media.media_path.pk],
        )

        response = self.client.get(url)
        assert response.status_code == 200

        json_data = response.json()
        assert json_data["path"] == str(ref_media.media_path.path)

        if use_tv:
            assert json_data["tv"] == ref_media.pk
            assert json_data["movie"] is None
        else:
            assert json_data["tv"] is None
            assert json_data["movie"] == ref_media.pk
