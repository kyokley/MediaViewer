import pytest
from django.contrib import admin
from django.urls import reverse

from mediaviewer.admin import MediaPathAdmin
from mediaviewer.models import FilenameScrapeFormat, MediaPath, Movie, Poster, TV


@pytest.mark.django_db
@pytest.mark.parametrize(("field_name", "media_model"), (("tv", TV), ("movie", Movie)))
def test_media_path_admin_media_choices_are_sorted_and_show_pk(field_name, media_model):
    media_objects = [
        media_model.objects.create(name="beta"),
        media_model.objects.create(name="Alpha"),
        media_model.objects.create(name="alpha"),
    ]
    model_admin = MediaPathAdmin(MediaPath, admin.site)
    field = model_admin.formfield_for_foreignkey(
        MediaPath._meta.get_field(field_name), request=None
    )

    choices = list(field.queryset)

    assert [media.pk for media in choices] == [
        media.pk
        for media in sorted(
            media_objects, key=lambda media: (media.name.lower(), media.pk)
        )
    ]
    assert [field.label_from_instance(media) for media in choices] == [
        f"<{media_model.__name__} pk:{media.pk} n:{media.name} f:False>"
        for media in choices
    ]


@pytest.mark.django_db
def test_media_file_admin_regenerates_display_name(admin_client, create_tv_media_file):
    media_file = create_tv_media_file(display_name="S01 E01")
    poster = Poster.objects.create(episodename="Pilot")
    url = reverse("admin:mediaviewer_mediafile_change", args=[media_file.pk])

    response = admin_client.post(
        url,
        {
            "media_path": media_file.media_path_id,
            "filename": media_file.filename,
            "scraper": FilenameScrapeFormat.new("", "", "").pk,
            "_poster": poster.pk,
            "season": 0,
            "episode": 2,
            "display_name": "Manual edit",
        },
    )

    assert response.status_code == 302
    media_file.refresh_from_db()
    assert media_file.display_name == "S00 E02: Pilot"


@pytest.mark.django_db
def test_media_path_inline_regenerates_display_name(admin_client, create_tv_media_file):
    media_file = create_tv_media_file(display_name="S01 E01")
    path = media_file.media_path
    url = reverse("admin:mediaviewer_mediapath_change", args=[path.pk])

    response = admin_client.post(
        url,
        {
            "_path": path._path,
            "tv": path.tv_id,
            "mediafile_set-TOTAL_FORMS": 1,
            "mediafile_set-INITIAL_FORMS": 1,
            "mediafile_set-0-id": media_file.pk,
            "mediafile_set-0-filename": media_file.filename,
            "mediafile_set-0-scraper": FilenameScrapeFormat.new("", "", "").pk,
            "mediafile_set-0-season": 1,
            "mediafile_set-0-episode": 3,
            "mediafile_set-0-display_name": "Manual edit",
        },
    )

    assert response.status_code == 302
    media_file.refresh_from_db()
    assert media_file.display_name == "S01 E03"


@pytest.mark.django_db
def test_unrelated_admin_edit_preserves_display_name(
    admin_client, create_movie_media_file
):
    media_file = create_movie_media_file(display_name="Imported title")
    url = reverse("admin:mediaviewer_mediafile_change", args=[media_file.pk])

    response = admin_client.post(
        url,
        {
            "media_path": media_file.media_path_id,
            "filename": media_file.filename,
            "scraper": FilenameScrapeFormat.new("", "", "").pk,
            "hide": "on",
            "display_name": "Manual edit",
        },
    )

    assert response.status_code == 302
    media_file.refresh_from_db()
    assert media_file.hide
    assert media_file.display_name == "Imported title"
