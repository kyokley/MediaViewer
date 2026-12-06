import pytest
import uuid

from mediaviewer.models import MediaFile


def nested_media_path_id(media_path_id):
    padded_id = f"{media_path_id:09d}"
    return f"{padded_id[:3]}/{padded_id[3:6]}/{padded_id[6:]}"


@pytest.mark.django_db
class TestDownloadLinkB2:
    def test_uuid_video_uses_nested_prefix_and_original_suffix(
        self, create_tv_media_file, mocker
    ):
        mf = create_tv_media_file(filename="Actual Name.mkv")
        mf.b2_uuid = uuid.uuid4()
        mf.save()
        mf.media_path._path = f"b2://mybucket/archive/{mf.media_path.pk}/Show/"
        mf.media_path.save()
        client = mocker.patch("mediaviewer.b2.get_b2_client").return_value
        mf.downloadLink("guid")
        client.generate_presigned_url.assert_called_once_with(
            bucket="mybucket",
            key=(f"archive/{nested_media_path_id(mf.media_path.pk)}/{mf.b2_uuid}.mkv"),
            expires_in=None,
        )

    def test_uuid_movie_uses_matching_mediafile(self, create_movie, mocker):
        movie = create_movie()
        mp = movie.media_path
        mp._path = f"b2://mybucket/movies/{mp.pk}/Movie/"
        mp.filename = "Movie.Name.mp4"
        mp.save()
        mf = MediaFile.objects.create(
            media_path=mp, filename=mp.filename, b2_uuid=uuid.uuid4()
        )
        client = mocker.patch("mediaviewer.b2.get_b2_client").return_value
        movie.downloadLink("guid")
        client.generate_presigned_url.assert_called_once_with(
            bucket="mybucket",
            key=f"movies/{nested_media_path_id(mp.pk)}/{mf.b2_uuid}.mp4",
            expires_in=None,
        )

    def test_tv_media_file_uses_presigned_url(self, create_tv_media_file, mocker):
        mf = create_tv_media_file()
        mp = mf.media_path
        mp._path = "b2://mybucket/tv/ShowName/"
        mp.save()
        mock_client = mocker.patch("mediaviewer.b2.get_b2_client")
        mock_client.return_value.generate_presigned_url.return_value = (
            "https://presigned/url"
        )

        url = mf.downloadLink("guid")

        assert url == "https://presigned/url"
        mock_client.return_value.generate_presigned_url.assert_called_once_with(
            bucket="mybucket", key=f"tv/ShowName/{mf.filename}", expires_in=None
        )

    def test_movie_uses_stored_filename(self, create_movie, mocker):
        movie = create_movie()
        mp = movie.media_path
        mp._path = "b2://mybucket/movies/Movie Name/"
        mp.filename = "The.Movie.2024.mkv"
        mp.save()
        mock_client = mocker.patch("mediaviewer.b2.get_b2_client")
        mock_client.return_value.generate_presigned_url.return_value = (
            "https://presigned/url"
        )

        url = movie.downloadLink("guid")

        assert url == "https://presigned/url"
        mock_client.return_value.generate_presigned_url.assert_called_once_with(
            bucket="mybucket",
            key="movies/Movie Name/The.Movie.2024.mkv",
            expires_in=None,
        )

    def test_movie_without_filename_raises(self, create_movie, mocker):
        movie = create_movie()
        mp = movie.media_path
        mp._path = "b2://mybucket/movies/Movie Name/"
        mp.save()
        mocker.patch("mediaviewer.b2.get_b2_client")

        with pytest.raises(ValueError, match="no MediaPath.filename"):
            movie.downloadLink("guid")

    def test_non_b2_media_is_unsupported(self, create_tv_media_file):
        mf = create_tv_media_file()

        with pytest.raises(ValueError, match="non-B2"):
            mf.downloadLink("guid")

    def test_non_b2_movie_is_unsupported(self, create_movie):
        movie = create_movie()

        with pytest.raises(ValueError, match="non-B2"):
            movie.downloadLink("guid")


@pytest.mark.django_db
class TestAutoPlayDownloadLinkB2:
    def test_b2_returns_presigned_url_without_suffix(
        self, create_tv_media_file, mocker
    ):
        mf = create_tv_media_file()
        mp = mf.media_path
        mp._path = "b2://mybucket/tv/ShowName/"
        mp.save()
        mock_client = mocker.patch("mediaviewer.b2.get_b2_client")
        mock_client.return_value.generate_presigned_url.return_value = (
            "https://presigned/url"
        )

        url = mf.autoplayDownloadLink("guid")

        assert url == "https://presigned/url"

    def test_non_b2_autoplay_is_unsupported(self, create_tv_media_file):
        mf = create_tv_media_file()

        with pytest.raises(ValueError, match="non-B2"):
            mf.autoplayDownloadLink("guid")

    def test_movie_returns_none(self, create_movie):
        movie = create_movie()

        assert movie.autoplayDownloadLink("guid") is None


@pytest.mark.django_db
class TestMediaFileB2:
    def test_video_url_uses_nested_layout(self, create_tv_media_file, mocker):
        mf = create_tv_media_file(filename="episode.mp4")
        media_path = mf.media_path
        media_path._path = "b2://mybucket/tv/Show/"
        media_path.save()
        mf.b2_uuid = "12345678-1234-5678-1234-567812345678"
        mf.save()
        mock_client = mocker.patch("mediaviewer.b2.get_b2_client")

        mf.downloadLink("guid")

        mock_client.return_value.generate_presigned_url.assert_called_once_with(
            bucket="mybucket",
            key=f"{media_path.b2_upload_prefix}{mf.b2_uuid}.mp4",
            expires_in=None,
        )

    def test_media_file_is_b2(self, create_tv_media_file):
        mf = create_tv_media_file()
        mf.media_path._path = "b2://mybucket/tv/ShowName/"
        mf.media_path.save()

        assert mf.media_path.is_b2
        assert isinstance(mf, MediaFile)
