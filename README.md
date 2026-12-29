# MediaViewer [![Docker Image CI](https://github.com/kyokley/MediaViewer/actions/workflows/publish.yml/badge.svg)](https://github.com/kyokley/MediaViewer/actions/workflows/publish.yml)
Website to track tv shows and movies

## Single-page navigation

MediaViewer uses [django-htmx](https://django-htmx.readthedocs.io/en/latest/)
for server-rendered single-page navigation. Catalog, detail, request, settings,
and player pages keep their existing URLs. Direct visits still render complete
pages; HTMX navigation replaces the application content without reloading shared
assets. Existing DataTables search, sorting, and scrolling remain AJAX-backed.

Authentication, passkeys, downloads, and external links retain native browser
navigation. Form submissions retain Django CSRF protection and do not add write
endpoints to browser history. HTMX history snapshots are disabled so rendered
account and playback information is not stored in its local-storage cache.
History restoration fetches the page again.

Ordinary pages use a `same-origin` referrer policy so native forms retain their
request origin for CSRF validation. Player pages use `no-referrer`; navigation
updates the policy when entering or leaving playback.

The application shell lives in `mediaviewer/templates/mediaviewer/home.html`.
`mediaviewer/static/assets/navigation.js` owns page transitions. Page scripts
register their initializers with `window.MediaViewerNavigation.registerPageInit()`
rather than initializing on document readiness. Widgets release listeners and resources
before their content is replaced. The player lifecycle is exposed through
`window.MediaViewerPlayer`; progress writes are ordered across player instances.
Navigation failures leave the current content visible.

Install Python dependencies from `uv.lock` and run `collectstatic` during
deployment so django-htmx's bundled JavaScript is served with the other assets.
No separate frontend framework is required.

## Passkey deployment

MediaViewer uses `webauthn` in Django and the local `@simplewebauthn/browser`
asset for passkey registration and sign-in. Install dependencies from
`uv.lock` and `package-lock.json`, run `python manage.py migrate` to apply
`0082_passkeys`, and run `python manage.py collectstatic --noinput`. The
browser-facing HTTPS host is the WebAuthn relying party ID. When using a
reverse proxy, configure it and Django so Django sees the public host and
HTTPS scheme.

After migrating the database, set `PASSWORDLESS_API_SECRET` in the command's
environment to the Passwordless.dev application's secret. Run the import before
the hosted service shuts down on January 28, 2027. See the
[shutdown notice](https://docs.passwordless.dev/guide/eol) and the
[credential export API](https://docs.passwordless.dev/guide/api#credentialslist).

```sh
python manage.py importpasskeys --origin https://media.example.com
```

The command imports passkeys directly from the API. If the API lists 1,000 users,
the command also checks local usernames and Django user IDs. Supply
`--user-ids users.txt` to include any additional historical IDs, one per line.

To save a backup before importing, add `--output passwordless-export.json`.
Use a new filename on access-controlled storage. The backup includes users,
credentials, aliases, sign-in settings, and available authenticator lists.

To retry from the saved dump, pass it as a positional argument. Individual
credential lists and `{"values": [...]}` responses also work in this mode.

```sh
python manage.py importpasskeys passwordless-export.json --origin https://media.example.com
```

Use the same browser origin and hostname that were used for registration.
The command matches the exported account to the local user, preserves the
credential's user handle and signature counter, and leaves previously
imported credentials intact on reruns. Keep the exports private. Users whose
credentials cannot be imported can request an email sign-in link and register
a new passkey. Passkey sign-in requires an authenticator that can verify the
user.

Remove `PASSKEY_API_URL` and `PASSKEY_API_PRIVATE_KEY` from the deployment
environment. The `deletepasskeys` management command revokes a user's
credentials in the MediaViewer database.

## TheTVDB filename inference

TV filename inference parses the title and `SxxEyy` episode marker locally, then
uses TheTVDB v4 to resolve the canonical series name. Configure
`THETVDB_API_KEY` with a TheTVDB API key to enable lookup. `THETVDB_PIN` is
optional and is sent only when configured. Missing credentials, network/API
errors, malformed results, or ambiguous matches leave inference unresolved.

These settings are separate from `TVDB_API_KEY` and the existing `API_KEY`,
which remain in use by the existing TMDb-backed metadata helpers. When
inference creates a B2 media path, it preserves any existing local path and
uses `B2_BUCKET_NAME` and `B2_NAME_PREFIX` for the B2 location. The infer API
response shape remains unchanged.

## B2 TV episode metadata

New UUID TV uploads infer season and episode locally from the logical filename,
not the UUID object key. Recognized episodes receive a linked poster, followed
by best-effort episode metadata enrichment after the upload transaction commits.
Enrichment runs synchronously in the request's commit path and can increase
upload response latency. Metadata request failures do not undo the committed
upload.

Normal successful uploads do not require a `generateposters` run. That command
remains available to retry missing metadata. The repository does not configure a
schedule for this command; deployments must invoke it manually or supply their
own scheduler. The command can process unrelated incomplete posters and makes
external requests.

Existing uploads are not repaired by replaying the upload request. Any backfill
for affected UUID TV records remains a separate, explicit operation and has not
been performed here. Local episode inference preserves existing coordinates and
poster contents; unrecognized filenames still need manual correction. Avoid
`infer_scraper()` for this repair because it deletes the existing poster before
inference.

## B2 object key layout

Under the configured prefix, each B2 key adds exactly three MediaPath ID
directories. The positive MediaPath ID is padded to nine decimal digits and
split into three-digit segments: ID `1` uses
`000/000/001/`, ID `1234567` uses `001/234/567/`, and ID `999999999` uses
`999/999/999/`. IDs outside `1` through `999999999` fail closed. Files for a
MediaPath stay together below that three-directory prefix. Files are not
sharded by UUID, and the number of files within a MediaPath directory is not
capped.

The bulk `upload_to_b2` command stores its logical
`<configured-prefix>/<MediaPath-ID>/<local-directory>/` URI unchanged; the
nested object prefix is derived from that URI when files are uploaded or read.

## B2 playback and download URLs

MediaViewer signs video, subtitle, and direct-download URLs with B2's
S3-compatible API using `boto3`. This preserves partial-content responses for
full-file range requests such as `Range: bytes=0-`, unlike the Native download
API. The S3 endpoint and region come from the cached Native
`b2_authorize_account` response; no separate endpoint or AWS credentials setting
is required.

Keep using `B2_APPLICATION_KEY_ID` and `B2_APPLICATION_KEY`. The application key
must be a regular B2 application key, not the master key, and must have
`readFiles` access to the relevant bucket and object prefix. A key with only
`shareFiles` cannot authorize these downloads. Upload and deletion capabilities
remain separate and unchanged.

The bucket's **S3 CORS rules** must permit `GET` from the deployed player origins
and allow the `Range` request header. Native-only download CORS rules do not
authorize S3 requests. Preserve existing rules when updating bucket configuration; the
application does not change CORS settings automatically.

`B2_PRESIGNED_URL_EXPIRY` still controls URL lifetime in seconds, defaulting to
14,400 (four hours). Supported values are 1 through 604,800 (seven days).
Content-disposition filenames and exact object keys are included in the signed
request. Signed URLs grant temporary access; keep them out of logs and shared
reports. Signing failures do not fall back to Native download URLs.

Install the updated `uv.lock` dependencies or rebuild the deployment image.
Stored `b2://` paths, object layouts, Native uploads and deletions, and migration
publication behavior are unchanged. No database migration or media reupload is
needed. After deployment, verify embedded Safari playback, subtitles, seeking,
and AirPlay separately; direct-URL playback does not establish CORS or receiver
compatibility.

## B2 deletion

Deleting a B2-backed `MediaFile`, including queryset and cascade deletions,
removes its video and its own `subtitle_files` from B2 after the database
transaction commits. Local files and movie subtitles stored on `MediaPath`
are not removed. Cleanup uses the native B2 API to list and permanently delete
all uploaded versions and hide markers for each exact object key; similarly
prefixed objects are not deleted.

The application key needs `listFiles` and `deleteFiles` capabilities for the
bucket and object names being deleted. Object Lock retention or legal holds can
prevent deletion. Cleanup runs synchronously after commit. Failures are logged
without undoing the database deletion, and there is no automatic retry; failed
objects require manual cleanup using the bucket and key in the log.

## B2-only playback

Playback and download links require B2-backed media. Catalog records with local
paths remain available for history and metadata, but cannot issue playback URLs.
The retired streaming service's authentication backend, health checks, UI status,
and management commands are no longer used.

Remove obsolete streaming-service environment overrides and scheduled commands
from deployment configuration. Existing service-account passwords and API tokens
are not revoked automatically; audit and revoke unused credentials separately.

Apply `0081_retire_streaming_status` during deployment. It drops the obsolete
status table and permanently deletes its rows. Rolling back recreates an empty
table; it does not restore status history.
Applied migration files retain historical names so existing databases and fresh
installations share the same migration history. Media, viewing history, and
catalog data are not deleted by this retirement.

The staff-only migration APIs and their stored state remain available with
ordinary staff authentication. Their retirement is separate from playback.

## Duplicate local episode cleanup

Data migration `0076_remove_duplicate_local_mediafiles` targets the two audited
duplicate groups only. It removes MediaFile `7999`, retaining `8001` under
MediaPath `288` (The Chi S01E05), and removes `9955`, retaining `9956` under
MediaPath `378` (Harley Quinn S02E04). The smaller primary key determines which
duplicate is removed; unrelated duplicate groups are not changed.
Targets are identified by record IDs, without hard-coded local filenames. Each
pair must still have matching filenames.

The migration deletes the removed rows' comments/viewed flags, watch progress,
download tokens, and unreferenced episode posters with their metadata links.
Shared posters, users, MediaPaths, TV series, scraper definitions, and metadata
entities remain. It does not delete local media, poster image files, or B2 objects.

Already-absent pairs are left alone. If both rows exist but no longer match the
expected local duplicate group, the migration aborts instead of deleting them.
This data deletion is irreversible: back up the database and pause ordinary
writers before applying it through `python manage.py migrate`.

## Repair legacy apostrophe filename mismatches

Data migration `0077_repair_local_mediafile_filenames` repairs only the 44 audited
MediaFile IDs under MediaPaths `52`, `55`, `112`, `115`, `116`, and `181`. It
removes ASCII apostrophes from their stored filenames to match the confirmed
existing files. No local filenames are embedded in the migration.

Only `MediaFile.filename` changes. Record IDs, timestamps, posters, comments,
watch progress and its hashes, download tokens, and parent associations remain
unchanged. The migration does not rename, read, upload, or delete media files.

Missing or already-corrected targets are skipped. Targets still needing repair
must remain on their expected local TV paths without B2 UUIDs. Existing filename
collisions and collisions between planned repairs abort the entire operation
before any update. Unrelated records are never normalized automatically.

This is an irreversible metadata repair: removing apostrophes loses their
original positions. Back up the database and pause ordinary writers before
applying it through `python manage.py migrate`. The migration trusts the prior
filesystem audit; it does not inspect the media host during deployment.

## Exclude a duplicate legacy movie source

Data migration `0078_skip_duplicate_movie_source` marks only stale MediaPath
`560` as skipped. Active MediaPath `723`, owned by Movie `328`, already represents
the same film. Movie `165` and its history remain intact; this repair does not
merge or delete either movie or create a second owner for the valid directory.

The migration checks ownership, audited path fingerprints, the enabled current
source, and matching poster film identifiers and release dates. Changed or
unexpectedly associated records abort the operation. Missing, already-skipped,
or already-published stale sources are left alone. No private filenames or paths
are embedded in code.

Only the stale source's `skip` flag changes. All other fields, timestamps, viewing
history, tokens, posters, and media files remain unchanged. The migration has no
automatic reverse operation; back up the database and pause ordinary writers
before applying it. Review any future catalog merge separately.

## Exclude an unavailable movie source

Data migration `0079_skip_unavailable_movie_source` sets only MediaPath `432`'s
`skip` flag. Its movie, Movie `37`, and all related records remain intact. This
is an explicitly approved exclusion from migration and conversion, not recovery
of the missing media.

The migration checks the audited path fingerprint, local ownership, and absence
of sibling paths, media files, and migration associations before changing an
active source. Unexpected changes abort the operation. Missing, already-skipped,
or already-published sources are left alone. No private path is embedded in code,
and no media files are accessed or changed.

Back up the database and pause ordinary writers before application. There is no
automatic reverse operation. After locating or restoring the media, verify its
path and ownership before deliberately re-enabling the source.
