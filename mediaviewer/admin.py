from django import forms
from django.contrib import admin
from django.db.models.functions import Lower
from django.db import transaction

from mediaviewer.models import (
    TV,
    Collection,
    DonationSite,
    DownloadToken,
    FilenameScrapeFormat,
    Genre,
    MediaFile,
    MediaPath,
    Movie,
    Passkey,
    PasskeyChallenge,
    Poster,
    Request,
    SiteGreeting,
    UserSettings,
    VideoProgress,
    ApiKey,
)


@admin.register(DownloadToken)
class DownloadTokenAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "user",
        "displayname",
        "ismovie",
        "date_created",
        "og_title",
        "og_type",
        "og_url",
        "og_image",
    )
    search_fields = (
        "id",
        "displayname",
        "user__username",
    )


@admin.register(Request)
class RequestAdmin(admin.ModelAdmin):
    list_display = (
        "user",
        "name",
        "done",
        "datecreated",
    )
    ordering = ("-datecreated",)


@admin.register(FilenameScrapeFormat)
class FilenameScrapeFormatAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "nameRegex",
        "seasonRegex",
        "episodeRegex",
        "subPeriods",
        "useSearchTerm",
    )


@admin.register(UserSettings)
class UserSettingsAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "username",
        "last_watched_tv",
        "last_watched_movie",
    )
    search_fields = ("user__username",)
    ordering = ("user__username",)


@admin.register(DonationSite)
class DonationSiteAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "site_name",
        "url",
    )


@admin.register(VideoProgress)
class VideoProgressAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "user",
        "file_filename",
        "offset",
        "date_edited",
    )

    def file_filename(self, obj):
        movie_or_mf = obj.movie or obj.media_file
        return movie_or_mf.full_name if movie_or_mf else None

    file_filename.short_description = "File"


@admin.register(Genre)
class GenreAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "genre",
    )
    search_fields = (
        "id",
        "genre",
    )


@admin.register(SiteGreeting)
class SiteGreetingAdmin(admin.ModelAdmin):
    ordering = ("-id",)


class MediaPathInline(admin.TabularInline):
    model = MediaPath
    readonly_fields = ["tv", "movie"]
    show_change_link = True
    extra = 0
    raw_id_fields = (
        "tv",
        "movie",
    )


@admin.register(TV)
class TVAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "name",
        "finished",
        "hide",
    )
    search_fields = ("name",)
    list_filter = ("finished", "hide")
    inlines = [MediaPathInline]
    raw_id_fields = ("_poster",)
    actions = (
        "hide",
        "unhide",
        "finished",
        "unfinished",
        "repopulate_poster_data",
    )

    def hide(self, request, queryset):
        queryset.update(hide=True)

    def unhide(self, request, queryset):
        queryset.update(hide=False)

    def finished(self, request, queryset):
        queryset.update(finished=True)

    def unfinished(self, request, queryset):
        queryset.update(finished=False)

    def repopulate_poster_data(self, request, queryset):
        queryset.populate_poster()


@admin.register(Movie)
class MovieAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "name",
        "hide",
    )
    search_fields = ("name",)
    list_filter = ("hide",)
    inlines = [MediaPathInline]
    raw_id_fields = ("_poster",)
    actions = (
        "hide",
        "unhide",
        "repopulate_poster_data",
    )

    def hide(self, request, queryset):
        queryset.update(hide=True)

    def unhide(self, request, queryset):
        queryset.update(hide=False)

    def repopulate_poster_data(self, request, queryset):
        queryset.populate_poster()


class MediaFileAdminForm(forms.ModelForm):
    def save(self, commit=True):
        media_file = self.instance
        # Preserve imported display names when editing unrelated fields.
        name_fields = {"media_path", "season", "episode", "_poster"}
        if (
            self.is_valid()
            and (not media_file.pk or name_fields.intersection(self.changed_data))
            and media_file.media_path.media is not None
        ):
            media_file.populate_display_name()
        return super().save(commit=commit)


class MediaFileInline(admin.TabularInline):
    model = MediaFile
    form = MediaFileAdminForm
    readonly_fields = ("display_name",)
    show_change_link = True
    ordering = ("season", "episode")
    extra = 0
    raw_id_fields = (
        "scraper",
        "_poster",
    )


@admin.register(MediaPath)
class MediaPathAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "path",
        "tv",
        "movie",
        "skip",
    )
    search_fields = ("_path",)
    list_filter = ("skip",)
    inlines = [MediaFileInline]
    actions = (
        "skip",
        "unskip",
    )

    def skip(self, request, queryset):
        queryset.update(skip=True)

    def unskip(self, request, queryset):
        queryset.update(skip=False)

    def formfield_for_foreignkey(self, db_field, request, **kwargs):
        formfield = super().formfield_for_foreignkey(db_field, request, **kwargs)
        if db_field.name in ("tv", "movie"):
            formfield.queryset = formfield.queryset.order_by(Lower("name"), "pk")
        return formfield


@admin.register(MediaFile)
class MediaFileAdmin(admin.ModelAdmin):
    form = MediaFileAdminForm
    readonly_fields = ("display_name",)
    list_display = (
        "id",
        "filename",
        "display_name",
        "media_path",
        "hide",
    )
    search_fields = ("filename",)
    list_filter = ("hide",)
    raw_id_fields = (
        "media_path",
        "_poster",
    )
    actions = (
        "infer_scrapers",
        "hide",
        "unhide",
        "repopulate_poster_data",
        "refresh_display_name",
    )

    def infer_scrapers(self, request, queryset):
        queryset.infer_scrapers()

    def refresh_display_name(self, request, queryset):
        queryset.refresh_display_name()

    def hide(self, request, queryset):
        queryset.update(hide=True)

    def unhide(self, request, queryset):
        queryset.update(hide=False)

    def repopulate_poster_data(self, request, queryset):
        queryset.populate_poster()


@admin.register(Poster)
class PosterAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "name",
        "season",
        "episode",
        "ref_obj",
        "imdb",
        "tmdb",
        "has_image",
    )
    search_fields = (
        "tv__name",
        "movie__name",
        "media_file__filename",
    )
    ordering = ("-id",)
    actions = ("repopulate_data", "clear_and_populate")

    def get_queryset(self, request):
        qs = super().get_queryset(request)
        qs = qs.select_related(
            "tv",
            "movie",
            "media_file__media_path__tv",
        )
        return qs

    def _populate(self, queryset, clear=False):
        for poster in queryset:
            with transaction.atomic():
                poster.populate_data(clear=clear)
                poster.save()

    def repopulate_data(self, request, queryset):
        self._populate(queryset)

    repopulate_data.description = "Re-populate Data"

    def clear_and_populate(self, request, queryset):
        queryset.update(
            imdb="",
            tmdb="",
            plot="",
            extendedplot="",
            episodename="",
            tagline="",
            release_date=None,
        )
        self._populate(queryset, clear=True)

    clear_and_populate.description = "Clear and Populate"


@admin.register(Collection)
class CollectionAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "name",
    )
    search_fields = ("name",)


@admin.register(ApiKey)
class ApiKeyAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "key",
        "user",
    )
    search_fields = ("user",)


@admin.register(Passkey)
class PasskeyAdmin(admin.ModelAdmin):
    list_display = ("id", "user", "rp_id", "credential_id_prefix", "sign_count")
    list_select_related = ("user",)
    search_fields = ("user__username", "rp_id", "=credential_id")
    fields = ("id", "user", "rp_id", "credential_id", "sign_count")

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


@admin.register(PasskeyChallenge)
class PasskeyChallengeAdmin(admin.ModelAdmin):
    list_display = ("user", "origin", "expires_at")
    list_display_links = None
    list_select_related = ("user",)
    ordering = ("-expires_at",)

    def has_view_permission(self, request, obj=None):
        # The challenge value is the primary key and would appear in detail URLs.
        return obj is None and super().has_view_permission(request, obj)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


admin.site.site_url = "/mediaviewer"
