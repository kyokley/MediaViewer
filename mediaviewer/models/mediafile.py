import re
from pathlib import Path

from django.db import models, transaction
from django.db.models.signals import post_delete, pre_delete
from django.dispatch import receiver
from django.urls import reverse

from mediaviewer.log import log
from mediaviewer.utils import get_search_query

from .core import TimeStampModel, ViewableManagerMixin, ViewableObjectMixin
from .filenamescrapeformat import FilenameScrapeFormat
from .poster import Poster

yearRegex = re.compile(r"20\d{2}\D?.*$")
dvdRegex = re.compile(r"[A-Z]{2,}.*$")
formatRegex = re.compile(r"\b(xvid|avi|XVID|AVI)+\b")
punctuationRegex = re.compile(r"[^a-zA-Z0-9]+")

EPISODE = "episode"
SEASON = "season"


class MediaFileQuerySet(models.QuerySet):
    def delete(self, *args, **kwargs):
        Poster.objects.filter(pk__in=self.values("_poster")).delete()
        return super().delete(*args, **kwargs)

    def search(self, search_str):
        qs = self
        if search_str:
            filename_query = get_search_query(search_str, ["display_name"])

            qs = qs.filter(filename_query)
        return qs

    def infer_scrapers(self):
        for mf in self:
            mf.infer_scraper()

    def refresh_display_name(self):
        for mf in self:
            mf.refresh_display_name()

    def populate_poster(self):
        posters = Poster.objects.filter(media_file__in=self)
        for poster in posters:
            poster.populate_data()
            poster.save()


class MediaFileManager(models.Manager, ViewableManagerMixin):
    def infer_all_scrapers(self):
        self.all().infer_scrapers()

    def infer_missing_scrapers(self):
        self.filter(scraper=None, b2_uuid__isnull=True).infer_scrapers()


class MediaFile(TimeStampModel, ViewableObjectMixin):
    media_path = models.ForeignKey(
        "mediaviewer.MediaPath", null=False, on_delete=models.CASCADE
    )
    filename = models.CharField(null=False, max_length=256)
    display_name = models.CharField(null=False, max_length=256, blank=True)
    season = models.PositiveSmallIntegerField(null=True, blank=True)
    episode = models.PositiveSmallIntegerField(null=True, blank=True)
    scraper = models.ForeignKey(
        "mediaviewer.FilenameScrapeFormat", null=True, on_delete=models.SET_NULL
    )
    _poster = models.OneToOneField(
        "mediaviewer.Poster",
        null=True,
        on_delete=models.SET_NULL,
        blank=True,
        related_name="media_file",
    )
    hide = models.BooleanField(null=False, blank=True, default=False)
    size = models.BigIntegerField(null=True, blank=True)
    # Subtitle file names stored alongside this media file in B2 (e.g. "Show.S01E01.mv-encoded.mp4.mv-encoded.mp4-0.vtt").
    subtitle_files = models.JSONField(null=True, blank=True, default=list)
    b2_uuid = models.UUIDField(null=True, blank=True, unique=True)

    objects = MediaFileManager.from_queryset(MediaFileQuerySet)()

    def __str__(self):
        return f"<{self.__class__.__name__} f:{self.filename} s:{self.season} e:{self.episode}>"

    def __repr__(self):
        return str(self)

    def _get_tvdb(self):
        return self.media_path.tv.tvdb if self.media_path.tv else None

    def _set_tvdb(self, val):
        if not self.media_path.tv:
            raise ValueError(f"{self} is not a TV media file")

        self.media_path.tv.tvdb = val

    tvdb = property(fget=_get_tvdb, fset=_set_tvdb)

    @property
    def media(self):
        if not hasattr(self, "_media"):
            self._media = self.media_path.media
        return self._media

    @property
    def tv(self):
        if not hasattr(self, "_tv"):
            self._tv = self.media_path.tv
        return self._tv

    @property
    def movie(self):
        if not hasattr(self, "_movie"):
            self._movie = self.media_path.movie
        return self._movie

    def is_tv(self):
        return bool(self.tv)

    def is_movie(self):
        return not self.is_tv()

    def is_media_file(self):
        return True

    @property
    def poster(self):
        if self._poster is None:
            self._poster = Poster.objects.from_ref_obj(self)
        return self._poster

    @property
    def name(self):
        return self.display_name

    @property
    def short_name(self):
        if self.is_tv():
            return self.media.name
        else:
            return self.name

    @property
    def full_name(self):
        if self.is_tv() and self.season is not None and self.episode is not None:
            name = f"{self.media.name} S{self.season:02} E{self.episode:02}"
            if self.poster and self.poster.episodename:
                name = f"{name}: {self.poster.episodename}"
        else:
            name = f"{self.media.name}"
        return name

    def refresh_display_name(self):
        if self.poster:
            episode_name = self.poster.episodename
            self.display_name = f"S{self.season:02} E{self.episode:02}: {episode_name}"
            self.save()

    def ensure_episode_fields(self):
        if not self.is_tv():
            return

        from mediaviewer.thetvdb import parse_tv_filename

        try:
            parsed = parse_tv_filename(self.filename)
        except (AttributeError, OverflowError, TypeError, ValueError, re.error):
            parsed = None

        if parsed is None:
            try:
                parsed = FilenameScrapeFormat._parse_configured_filename(self.filename)
            except (AttributeError, OverflowError, TypeError, ValueError, re.error):
                parsed = None

        pair = self._valid_episode_pair(parsed)
        changed_fields = set()
        if pair is not None:
            season, episode = pair
            if self.season is None and self.episode is None:
                self.season, self.episode = season, episode
                changed_fields.update(("season", "episode"))
            elif self.season == season and self.episode is None:
                self.episode = episode
                changed_fields.add("episode")
            elif self.episode == episode and self.season is None:
                self.season = season
                changed_fields.add("season")

        if self._valid_episode_pair((self.season, self.episode)) is None:
            return

        if self._poster_id is None:
            self._poster = Poster.objects.create()
            changed_fields.add("_poster")

        previous_display_name = self.display_name
        self.populate_display_name()
        if self.display_name != previous_display_name:
            changed_fields.add("display_name")

        if changed_fields:
            self.save(update_fields=tuple(changed_fields))

    @staticmethod
    def _valid_episode_pair(pair):
        if not isinstance(pair, (tuple, list)) or len(pair) not in (2, 3):
            return None
        season, episode = pair[-2:]
        if (
            isinstance(season, bool)
            or isinstance(episode, bool)
            or not isinstance(season, (int, str))
            or not isinstance(episode, (int, str))
            or isinstance(season, str)
            and not season.strip().isdigit()
            or isinstance(episode, str)
            and not episode.strip().isdigit()
        ):
            return None
        try:
            season, episode = int(season), int(episode)
        except (OverflowError, TypeError, ValueError):
            return None
        if not 0 <= season <= 32767 or not 1 <= episode <= 32767:
            return None
        return season, episode

    def infer_scraper(self, scrapers=None):
        if self.movie:
            return

        if not scrapers:
            scrapers = FilenameScrapeFormat.objects.all()

        if self._poster:
            self._poster.delete()
            self._poster = None

        for scraper in scrapers:
            self.scraper = scraper
            name = self.media.name
            season = self._scraped_season()
            episode = self._scraped_episode()
            if season and episode and int(episode) not in (64, 65):
                # Success!

                log.debug("Success!!!")
                log.debug(
                    f"Name: {name} Season: {season} Episode: {episode} Fullname: {self.full_name} FSid: {scraper.id}"
                )

                break
        else:
            self.scraper = None

        if self.scraper and self.tv:
            self.season = season
            self.episode = episode
            self.save()

            self.poster.populate_data()

        self.populate_display_name()

        self.save()

    def populate_display_name(self):
        if self.tv and self.season is not None and self.episode is not None:
            self.display_name = f"S{self.season:02} E{self.episode:02}"
            episode_name = self._poster.episodename if self._poster_id else ""
            if episode_name:
                self.display_name = f"{self.display_name}: {episode_name}"
        else:
            self.display_name = self.media.name

    def url(self):
        if self.is_tv():
            return reverse("mediaviewer:tvdetail", args=(self.id,))
        else:
            return reverse("mediaviewer:moviedetail", args=(self.id,))

    def last_watched_url(self):
        if self.is_tv():
            return '<a href="{}">{}</a>'.format(
                reverse("mediaviewer:tvshows", args=(self.media.id,)), self.media.name
            )
        else:
            return '<a href="{}">{}</a>'.format(
                reverse("mediaviewer:moviedetail", args=(self.id,)), self.full_name
            )

    def next(self):
        if self.is_movie():
            return None
        else:
            shows = list(self.tv.episodes())
            index = shows.index(self)
            if index + 1 >= len(shows):
                return None
            else:
                return shows[index + 1]

    def previous(self):
        if self.is_movie():
            return None
        else:
            shows = list(self.tv.episodes())
            index = shows.index(self)
            if index - 1 < 0:
                return None
            else:
                return shows[index - 1]

    def _scraped_season(self):
        return self._scraped_episode_or_season(SEASON)

    def _scraped_episode(self):
        return self._scraped_episode_or_season(EPISODE)

    def _scraped_episode_or_season(self, episode_or_season):
        if self.movie:
            return None

        if episode_or_season == EPISODE:
            regex_str = self.scraper.episodeRegex
        elif episode_or_season == SEASON:
            regex_str = self.scraper.seasonRegex
        else:
            raise Exception(f"Invalid episode_or_season. Got {episode_or_season}")

        regex = re.compile(regex_str)
        res = regex.findall(self.filename)
        val = res and res[0] or None
        return val and (val.isdigit() and val.zfill(2) or None) or None

    def ajax_row_payload(self, can_download, waiterstatus, user):
        poster = self.poster
        tooltip_img = (
            f"""data-bs-content="<img class='tooltip-img' src='{poster.image.url}' />\""""
            if poster and poster.image
            else ""
        )

        name_html = f'<a class="img-preview" href="{reverse("mediaviewer:tvdetail", args=(self.id,))}" data-bs-toggle="popover" data-bs-trigger="hover focus" data-bs-placement="auto" data-bs-custom-class="preview-tooltip" {tooltip_img}>{self.display_name}</a>'
        timestamp_html = f"""<center><span class="hidden_span">{self.date_created.isoformat()}</span>{self.date_created.date().strftime("%b %d, %Y")}</center>"""

        if can_download:
            if waiterstatus or self.media_path.is_b2:
                link_html = f"""<center><a class='btn-solid theme-info' name='download-btn' id={self.id} target=_blank rel="noopener noreferrer" onclick="openDownloadWindow('{self.id}')">Open</a></center>"""
            else:
                link_html = "Alfred is down"
        else:
            link_html = ""

        cell = """<center>"""

        if self.comments.filter(user=user, viewed=True).exists():
            cell = f"""{cell}<input class="viewed-checkbox" name="{self.id}" type="checkbox" checked onclick="ajaxTVCheckBox(['{self.id}'], false)" />"""
        else:
            cell = f"""{cell}<input class="viewed-checkbox" name="{self.id}" type="checkbox" onclick="ajaxTVCheckBox(['{self.id}'], false)" />"""
        viewed_html = f'{cell}<span id="saved-{self.id}"></span></center>'
        report_html = f"""<center><input class='report' name='report-{self.id}' value='Report' type='button' onclick="reportButtonClick('{self.id}', 'media_file')"/></center>"""

        payload = [
            viewed_html,
            name_html,
            link_html,
            timestamp_html,
            report_html,
        ]
        return payload


@receiver(pre_delete, sender=MediaFile)
def capture_mediafile_b2_delete_data(sender, instance, using, **kwargs):
    media_path = instance.media_path
    if not media_path.is_b2:
        instance._b2_delete_data = None
        return

    if instance.b2_uuid:
        prefix = media_path.b2_upload_prefix
        media_key = f"{prefix}{instance.b2_uuid}{Path(instance.filename).suffix}"
        subtitle_keys = [
            f"{prefix}{filename}" for filename in instance.subtitle_files or []
        ]
    else:
        media_key = media_path.file_key(instance.filename)
        subtitle_keys = [
            media_path.file_key(filename) for filename in instance.subtitle_files or []
        ]

    instance._b2_delete_data = (
        media_path.bucket,
        tuple(dict.fromkeys((media_key, *subtitle_keys))),
    )


@receiver(post_delete, sender=MediaFile)
def delete_mediafile_b2_objects(sender, instance, using, **kwargs):
    delete_data = getattr(instance, "_b2_delete_data", None)
    if not delete_data:
        return

    bucket, keys = delete_data

    def delete_objects(bucket=bucket, keys=keys):
        from mediaviewer.b2 import get_b2_client

        for key in keys:
            try:
                client = get_b2_client()
                client.delete_file(bucket=bucket, key=key)
            except Exception:
                log.exception("Failed to delete B2 object b2://%s/%s", bucket, key)

    transaction.on_commit(delete_objects, using=using)
