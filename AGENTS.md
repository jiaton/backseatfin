# BackseatFin

Watch your own Jellyfin or Emby library in a car's browser, including while driving,
where the car blocks `<video>` but not `<canvas>`. Built and tested on Tesla (Chromium
148 in the car).

1. **Jellyfin: a plugin, no server** (`jellyfin-plugin/`, GPLv3). It serves the player
   at `<jellyfin>/BackseatFin/` and adds `inject.js` to Jellyfin's web app. The player
   plays Jellyfin's own HLS transcode (engine `hls`). See "Jellyfin" below.
2. **Emby: the car host, no server** (the `frontend` image's nginx on `:8080`): Emby's
   own web app, except that its `index.html` also loads `inject.js`, which hands Play to
   our player. The player plays **Emby's own HLS transcode** exactly like Jellyfin's
   (`sources/mediaserver.ts`, engine `hls`): the two servers share this API. Emby has
   no plugin hook for web scripts, hence the nginx (`sub_filter`) instead of a plugin.
3. **The BackseatFin server** (`backend/`, compose profile `server`; Emby users can do
   without it):
   - **YouTube in the car** (`app/tube/`, the app's home screen): search, channels,
     playlists, followed channels' new uploads, history with resume — all
     local, no Google account. Play = the `youtube:<id>` stream: yt-dlp extracts
     YouTube's H.264 + AAC (bound to the server's IP, so the server relays it) and
     ffmpeg passes the H.264 through untouched (`StreamSpec.copy_video`, two inputs via
     `audio_url`), re-encoding only the sound to AAC 48 kHz. The player reorders the
     B-frames (`PlaybackSource.reorder`). See "YouTube in the car" below.
   - **HDR / Dolby Vision tone mapping** that works where Emby's doesn't: the player's
     "Auto" transcoder sends Dolby Vision profile 5 here (`player/transcoder.ts`); other
     HDR only when the viewer picks this server.
     ffmpeg re-encodes to H.264 + AAC in MPEG-TS, pushed over a WebSocket (engine
     **WebCodecs**), or MPEG-1/MP2 for **JSMpeg** where WebCodecs can't do H.264 + AAC.
   - **Settings** (`/settings` in the app): what you follow (unfollow), devices, language.
   - **Profiles** (`docs/profiles.md`): the owner's and up to 10 friends', each
     with its own history, follows, searches and recommendations; friends
     join by an invite link, cars by pairing from a signed-in phone.
   - **Google account per profile** (optional, `docs/google.md`): follows the profile's
     own private YouTube playlists and removes watched videos from its playlists. See "Google playlists".
   - Removed in 0.2: YouTube → Emby downloads (live play made them redundant, and many
     users have no Emby) and the car test page (the player's own messages and stats
     panel cover it). `core/db.py` drops their tables (`REMOVED_TABLES`).

Self-hosted for one household and its friends (profiles). Talks to YouTube (yt-dlp, its RSS feeds and image
hosts), Emby (HTTP API, as the viewer or with the server key) and, only when set up,
Google's OAuth and YouTube Data API (`tube/google_adapter.py`, as a profile's account) and
Telegram's Bot API (`telegram/adapter.py`, as the server's own bot).

## Setup / Test / Run

Everything runs in Docker: `cp .env.example .env`, fill it in, `docker compose up -d`.
`docker compose build` builds the images locally instead of pulling them.

Backend (`backend/`):
- Install: `poetry install`
- Dev server: `API_KEY=dev DATABASE_PATH=/tmp/bsf.db EMBY_URL=http://<emby>:8096 poetry run uvicorn app.main:app --reload`
  (needs `ffmpeg` on PATH for streams; the image has it)
- Tests: `poetry run pytest -q`, or in the image:
  `docker run --rm --entrypoint python backseatfin-server -m pytest -q`
  (conftest forces its own `API_KEY` and DB)
- Export the API schema after any backend schema change:
  `API_KEY=x poetry run python -m app.scripts.export_openapi > ../frontend/openapi.json`

Frontend (`frontend/`):
- Install: `npm install`; dev: `npm run dev` (proxies `/api`, WebSocket included, to :8000)
- Regenerate API types after `openapi.json` changes: `npm run gen:api`
- Tests: `npm run test` (Vitest + RTL + MSW), `npm run check:extensions` (a build with the
  example extension) · Lint: `npm run lint` · Build: `npm run build`

Jellyfin plugin (`jellyfin-plugin/`, .NET 10 SDK; Docker `mcr.microsoft.com/dotnet/sdk:10.0`
works): `cd frontend && npm run build:jellyfin` first (the DLL embeds `dist-jellyfin/`),
then `dotnet test BackseatFin.slnx` and `dotnet build -c Release Jellyfin.Plugin.BackseatFin`.
Try it in a throwaway `jellyfin/jellyfin` container: copy the DLL to
`/config/plugins/BackseatFin_0.1.0.0/` and restart.

CI (`.github/workflows/ci.yml`) runs the backend tests in the image, diffs the API
contract, runs the frontend's `check:api`, lint, tests and both builds, and tests and
builds the plugin. Tags `v*` (`release.yml`) publish `ghcr.io/<owner>/backseatfin-server`
and `-web`, the plugin zip on the GitHub release, and the plugin repository manifest on
GitHub Pages. Every release job can be re-run alone ("Re-run failed jobs"):
`.github/scripts/publish-release.sh` creates the release or replaces its files, the site
job deletes its own earlier `github-pages` artifact, and Pages deploys in its own `pages`
job (when deploy-pages says "No artifacts named github-pages", re-run just that job).

## Stack

- Backend: FastAPI · Python 3.12 · SQLModel over SQLite · Pydantic v2 · httpx · yt-dlp
  (+ Deno in the image for YouTube's JS challenges) · ffmpeg subprocesses · asyncio
  tasks for background work. Software decoding is enough for SDR: HEVC 1080p + PGS
  overlay → H.264 1080p runs at ~2.8× real time on an Intel N305.
- Frontend: Vite + React 19 + TS · shadcn/ui · Tailwind v4 · TanStack Query for the
  admin site. The player is framework-free (Media Chrome web components for controls).
  JSMpeg is vendored at `public/vendor/jsmpeg.min.js` (MIT). Two builds, both with
  `base: './'`:
  - `npm run build` (our server's image): `index.html` (admin SPA), `play.html` (car
    player, `player/main.ts`), and `src/inject/main.ts` → fixed-name `inject.js`.
    Relative asset URLs let the same files serve at the admin site's root and under
    `/car/` on the car host; `player/net.ts: API_PREFIX` picks `/car` from the page path.
  - `npm run build:jellyfin` (`vite.jellyfin.config.ts`, root `jellyfin/`) →
    `dist-jellyfin/`: `play.html` (`player/jellyfin-main.ts`), `car.html` (car-mode
    switch) and `inject.js`. The plugin embeds these files.
- The `frontend` image is nginx with two servers:
  - `:80`, the admin site (needs the server). It proxies `/api` (WebSocket upgrade on `/api/stream/ws`),
    resolving `backend` per request through Docker DNS, so a backend-only recreate
    recovers in ~10 s. `/assets/` is immutable; everything else is `no-cache`, so
    `inject.js` and the HTML pages update at once. `/privacy` and `/terms` (`privacy.html`,
    `terms.html`, English and Chinese in one page, `src/legal/`) need no sign-in and no
    backend; `docker/30-legal-pages.sh` fills in `BSF_OPERATOR_NAME`/`BSF_OPERATOR_CONTACT`
    at each start, outside the web root so the car host doesn't serve them. Keep them true:
    a change in what is stored, sent or asked for changes `privacy.html` (both languages
    and the date). An extension's changes do the same to its own section: the `privacy.ts` next
    to its module (`docs/extensions.md`), written into both articles at build time
    (`src/legal/privacy-sections.ts`, `vite.config.ts`), at the `<!-- extensions: … -->`
    marks; the page shows the latest of all the dates.
  - `:8080`, the car host (`templates/car-host.conf.template`, `EMBY_URL` filled in by
    the image's entrypoint). It serves Emby's `/web/` and `/web/index.html` with the
    script tag added (`sub_filter`, `Accept-Encoding` cleared), the player's static files
    at `/car/*` (prefix stripped), `/car/api/*` and `/car/health` to the optional server
    (resolved per request: no server = 502 for the API, a quiet 404 for `/car/health`
    with its error log at `crit`, and the player lets Emby transcode), and everything
    else to Emby.
- Users put both ports behind their own HTTPS reverse proxy (`docs/reverse-proxy.md`).
  WebCodecs needs a secure context.
- Jellyfin plugin: C# on .NET 10, built against `Jellyfin.Controller` 12.0.0 (loads on
  12.0+). `InjectStartupFilter` (registered by `PluginServiceRegistrator` as an
  `IStartupFilter`) rewrites `/web/` and `/web/index.html` responses to add the script tag
  (Jellyfin's web files are read-only in its image); `WebController` serves the embedded
  `dist-jellyfin` files at `/BackseatFin/{**path}` (`play` → play.html, `car` → car.html).
  `package.py` makes the release zip and the plugin repository `manifest.json` (GitHub
  Pages).

## Layering: domain folders + explicit ports (backend)

Domains: `auth/` (device cookies, pairing, profiles and invites, Emby player sessions), `tube/` (YouTube
browsing, the local library, followed playlists, recommendations, the
`youtube` stream resolver), `emby/` (playback info, progress reports, and the `emby`
stream resolver), `inbox/` (Send to car), `telegram/` (links sent to a bot), `stream/` (resolver dispatch + ffmpeg). Per domain: `routes.py` → `service.py` → `ports.py` (Protocol) ←
`adapter.py` (the only file importing yt_dlp, calling Emby over HTTP, or running
ffmpeg; `tube/` has two: `adapter.py` = yt-dlp, `web_adapter.py` = httpx for RSS feeds,
images and stream-URL checks; and `google_adapter.py` = httpx for Google's OAuth and
the YouTube Data API, the only file calling Google with an account). `tube/worker.py` holds the background loop; `tube/urls.py`,
`tube/formats.py`, `tube/cache.py`, `tube/recommend.py: pick`, `stream/choice.py` (which picture
for a level and a screen, for every source) and `core/image_hosts.py` are pure. `auth/` has
no external
adapter of their own (DB session + in-memory stores); `auth/ports.py` declares the
Emby token check that `emby.adapter.EmbyHttpApi` implements. `auth/deps.py` holds every
auth dependency (`require_auth`, `current_profile`, `require_owner`, `require_player`,
`require_ws_player`, `viewer_for`, `claimant_for`). Per-profile services take
`profile_id` explicitly (no global "current profile"); routes get it from
`current_profile`. `container._forget_profile_library` wires a profile's removal (auth)
to its YouTube library (tube).

Streams: a request is `StreamRequest(source="<kind>:<id>" | "test", t, audio, sub)`.
`StreamService` looks up the resolver for `<kind>` (`resolvers={"emby": …, "youtube": …}` in the
container), gets a `ResolvedInput` (a `StreamSpec` plus temp files to delete), takes a
slot (`stream/slots.py: SlotPolicy`, see "Stream slots" under Auth), and cleans up after. A new source (e.g. `youtube:`) = one resolver,
wired in the container. What sources share: `stream/choice.py: pick_picture` (H.264 for the level
and the screen, else the best other picture, transcoded), `StreamSpec.input_headers` (sent with
every request of **each** input, `input_url` and `audio_url`; never logged),
`core/image_hosts.py: ImageHosts` (the image proxy's allowlist: each source's hosts are
registered in the container, `img.example.com` or `*.example.com`; anything else is refused)
and `core/secrets.py` (secrets at rest: AES-GCM under `TOKEN_KEY`, a random nonce per write,
the purpose and the profile id as associated data).

**Extensions** (`app/extensions.py`, `docs/extensions.md`): installed packages with an entry
point in `backseatfin.extensions`, loaded at the end of `main.py` (services exist, tables not
yet): `register(ctx)` adds a router under `/api`, a resolver, a link resolver, a resume point, image hosts, a
refresh step, a profile-removal hook. Applied only when the whole `register` succeeded; a failing one is
logged (type and place, never the message: `app/failure.py`) and skipped, and its tables and
mapped classes are taken out of the shared metadata, or they'd stop `init_db` or every query;
one whose tables can't be created is skipped too (`_NewModels`). `container.extension_host` is
what they plug into. Removing a profile signs it out first (devices, invite), then runs the
removal hooks (20 s each, 40 s together); a failing one answers 503 and keeps the profile, signed out: SQLite
uses profile ids again, so left-over rows would be the next friend's. **Stable for
extensions**, a change needs a line in the release notes: `app.extensions`, `app.auth.deps`,
`app.core.db`, `app.core.secrets`, `app.core.types`, `app.core.image_hosts`,
`app.inbox.ports`, `app.stream.ports`, `app.stream.choice`, and the frontend list in the doc. In the
frontend they're built in: `virtual:bsf-extensions` (an alias in `vite.config.ts`, a path in
`tsconfig.app.json`) is `src/extensions/none.ts` unless `BSF_EXTENSIONS` names a module. The
app (`src/extensions/slots.tsx`, `components/source-switch.tsx`) and the player
(`player/extension.ts`) both load it, so it holds only lists with a `load`, and the player
never gets React (`npm run check:extensions` builds the example and checks, its player source
too). The example is
"Example Videos" (`tests/example_extension.py`, `src/extensions/example/`): made up, like
every example here.

`app/container.py` is the composition root: the one place concrete adapters are chosen
and cross-domain wiring happens. `app/core/` = config, DB, shared API types, secrets at rest and
the image-host registry only (a closed list: anything else needs a home of its own). Split files past ~250
lines.

## FE/BE type contract

`frontend/openapi.json` (committed) is exported from FastAPI; `src/lib/api/schema.d.ts`
is generated from it by `openapi-typescript`; `openapi-fetch` is the typed client.
Never hand-write API shapes. The frontend never calls Emby's API directly either:
Emby data comes through our typed `/api/emby/*`. Enforced in CI (contract diff) and in
the frontend image build (`check:api`).

API datetimes are always UTC with an offset (`…Z`): every response field is
`app.core.types.UtcDatetime`, never a bare `datetime` (a browser reads an ISO string
without one as local time, hours off in the car). SQLModel's `UTCDateTime` column type
already hands back aware values; `UtcDatetime` makes sure a naive one can't slip out.
`tests/test_api_datetimes.py` walks every route's response models and fails on a bare
`datetime`.

## Data access

SQLModel only, no raw SQL. No migration tool: `create_all`; additive columns need an
`_ensure_column` helper; a one-off data copy is a named function in
`core/migrations.py: COPIES`, run by `init_db` once and marked done in `DataMigration`
(copy and mark in one transaction, rows already there never copied twice); it logs
"data migration <name>: copied {counts}" for the deploy report. Losing the DB loses profiles, history, follows and
device cookies (devices re-pair). Pairings, player sessions and the invite failure
count are in memory by design.

- **Per profile** (`tube/models.py`, key `(profile_id, …)`): `ChannelFollow`,
  `PlaylistFollow` (+ `remove_after_play`), `ProfileWatched`, `ProfileSearch`, `ProfileInbox` (`inbox/models.py`),
  `GoogleAccount` (key `profile_id`), `PlaylistRemoval`, `TelegramLink` (`telegram/models.py`). **Shared**
  (fetched once, whoever follows): `Channel`/`Playlist` (name, title, refresh state),
  `FeedVideo`, `PlaylistItem`. A profile's feed = `FeedVideo` joined with its
  `ChannelFollow`. Unfollowed by everyone (or the last follower's profile removed) →
  the shared rows go (`prune_unfollowed`).
- **The local "Watch later" is gone** (after 1.4); its `profilelater` table is dropped
  since 1.5.1 (`REMOVED_TABLES`).
- **profiles-1** (1.1.0) copied the pre-profile tables (`followedchannel`,
  `watchedvideo`, `latervideo`, `followedplaylist`, `searchquery`) into the owner's
  profile and gave devices with `profile_id` NULL to the owner (NULL still reads as the
  owner's). The release after dropped those tables (`REMOVED_TABLES`) and the copy; its
  `DataMigration` row stays as a record. **Upgrading from 1.0.x: go through 1.1.x
  first.** `db._check_upgrade_path` refuses to start (changing nothing) when a legacy
  table still has rows and `profiles-1` isn't recorded.

## Background work

- `tube/worker.py: FeedRefreshLoop`: every `FEED_REFRESH_INTERVAL_SECONDS` re-reads
  every channel and playlist at least one profile follows (each once, however many
  follow it), runs the due playlist removals (Google), prunes the image cache, then runs the
  added steps (`add_step`): loading ffmpeg again (below) and the extensions'.
- `telegram/worker.py: TelegramLoop` (only with `TELEGRAM_BOT_TOKEN`): long-polls `getUpdates` (50 s),
  see "Send to car".
- ffmpeg is loaded before the first play (`FfmpegTranscoder.warm_up`): its first start in a
  fresh container reads ~400 MB from disk (it links ~200 libraries), ~3 s (measured on a home server;
  ~0.07 s after that). `ffmpeg -version`, and the HDR one when there is one, runs in the background at server
  start and again in every refresh round, since the system may drop it from memory. Low priority
  (`nice`, best-effort I/O at its lowest), but not the idle I/O class: a play that comes meanwhile needs
  the same files, and would wait for reads that a busy disk keeps putting off. A failure is one
  WARNING. One INFO line gives the seconds, later ones only when it was slow or gone from memory.
- The container drops to `PUID:PGID` (`backend/entrypoint.sh`, default 1000:1000) after
  updating yt-dlp (`YTDLP_AUTO_UPDATE`). The update installs `yt-dlp[default]` with its
  dependencies, never `--no-deps yt-dlp`: each release needs one exact `yt-dlp-ejs` (the JS
  challenge solver), and with another one formats go missing. Other packages move only when
  yt-dlp needs them newer, and websockets (under uvicorn) never to a new major. Only the
  download has a timeout: an install killed halfway leaves a yt-dlp the app can't import.
  `pip check`'s result is logged after it. At startup `tube/ytdlp_version.py` logs both versions, as a
  WARNING when they don't match (`tests/test_ytdlp_version.py` checks the command too).
- Each stream logs one INFO line, `stream start: <kind> first byte <s> s after resolve, resolved in
  <s> s` (`stream/service.py`; the source's kind only, no id or address). The second is from the
  request on: the wait for a slot, and a retry after a bot check, are in it.
- Streams: `-re` paced; the WS route closes the generator with `aclosing` so ffmpeg dies
  with the socket. Every URL input gets `-reconnect` (`_RECONNECT`): YouTube resets long
  connections, and without it a reset on the sound input left silent video playing on. Emby input = the original file via `/Videos/{id}/stream?static=true`
  with the token in `-headers`, never the URL. Audio and subtitle tracks are mapped by
  Emby's `MediaStream.Index` (= container stream index). Image subtitles (PGS/DVD) use
  `overlay`. Text/external subtitles are fetched as `.ass` from Emby and burned in with
  libass (glyphs from `fonts-noto-cjk` in the image; without it CJK subtitles render
  blank), with a `setpts` shift because input seeking restarts timestamps at 0.
- Emby extracts an *embedded* subtitle track by reading the whole file, which takes
  minutes on a multi-GB mkv. So `emby/subtitles.py: SubtitleCache` extracts in the
  background (10 min timeout) into `/app/data/subtitles/` (kept 60 days). A stream
  start waits ≤2 s for it; otherwise it plays without, the player polls
  `POST /api/emby/items/{id}/subtitles/{i}/prepare`, shows "Loading subtitles…", and
  reconnects once it's ready.

## YouTube in the car

- **API** (`/api/tube/*`, device cookie or API key, always the principal's profile
  (the API key: the owner's); `routes.py` browsing, `library_routes.py` the profile's own, `views.py` shared mapping): `home` (continue
  watching, followed playlists' shelves, followed channels' feed, recommended),
  `following`, `playlists/{id}/follow`, `search?q&kind=videos|channels|playlists`,
  `link?url` (a pasted link → kind + id), `videos/{id}` (+ `progress`), `channels/{id}`
  (+ `follow`), `playlists/{id}`, `history`, `image?u=` (thumbnails via
  the server; only registered image hosts, `core/image_hosts.py`: YouTube's are
  `tube/urls.py: IMAGE_HOSTS`; cached on disk,
  newest 4000 kept).
- **Caching** (`tube/service.py`): search 10 min, channels/playlists 30 min, a video's
  details (and stream URLs) until 30 min before YouTube's `expire`. One load per key in
  flight. Opening a video page extracts it (~5 s), so Play starts in ~1.5 s; `home`
  prefetches the first "continue watching" video. Before each stream picture and sound are
  each checked with a 1-byte range request (~40 ms); when neither the HLS nor the file
  pair answers, the video is extracted again.
- **YouTube's bot check** (`tube/video_loader.py`): now and then YouTube answers the
  server "Sign in to confirm you're not a bot" and lets the same video through seconds
  later. `adapter.py: _BOT_CHECK` holds its wordings → `TubeBlockedError` (a
  `TubeUnavailableError`). A viewer's load (video page, Play, send) makes at most 3
  attempts, one after the other, each as other yt-dlp clients (`ATTEMPT_CLIENTS`), 1.5 and
  2 s apart, and starts none that would end past 8 s; other errors are never retried. A
  retry set must give separate H.264 and sound with no sign-in or PO token (web_safari,
  mweb and tv don't, 2026-12). After a check, an answer with no picture `pick_stream` can use
  (`formats.py: has_picture`, `TubeNoFormatsError`) counts as blocked too and the next attempt
  follows; with no check before it, it's the video's own answer. Then the video backs off 10 min, doubling to 1 h, forgotten
  on success (in memory): prefetch (1 attempt) and progress reports leave it alone, a
  viewer's own load doesn't. Progress takes the video's card from the cache even when its
  URLs have expired (`TubeService.card`), so playing never extracts every 10 s.
  Each check logs one INFO line, `bot check: video <id> attempt <n> clients <…>`.
  The API answers 503 `{reason: "youtube_blocked"}` (`views.py: http_error`), the stream
  closes with 1013 and that reason; the app words it with a Retry button and never retries
  by itself (`lib/query-client.ts`; the player's splice waits a minute). The same goes for
  any source's `*_blocked` reason (`lib/api/blocked.ts: isBlockedReason`); an extension's
  player source words its own (`blocked`), else the sentence names it. A 1013 with any other
  reason is the busy server.
  Channel and playlist lists (feed loop, recommendations) go through YouTube's browse
  pages, where no check has been seen; one there isn't retried until the next round.
- **Format choice** (`tube/formats.py`; the size: `stream/choice.py`; order in `service.py: _playable`): **HLS first**,
  the plain files (DASH `https`) only when HLS doesn't answer. HLS is short segment
  requests, so no hour-long connection for YouTube to cut, and on 2026-10-23 every file
  URL of one client answered 403 while HLS played; seeks start in ~1 s either way.
  Sound language first (`formats.py: _track_rank`): many videos have dubs, one format per
  language (`140-0`, `140-1`…, `234-0`…), and ids and bitrates say nothing about which is
  which. The original track (yt-dlp's `language_preference` 10 or "original" in the note),
  else the default (5), else any; a descriptive one only when there's nothing else. HLS
  dubs have no `language_preference`, only a note ("… - dubbed"). No language data: all
  tracks are equal. The picture, within a kind (`choice.py: pick_picture`): H.264 within the level (short side ≤ its
  height) that is the smallest to cover the window (width ≥ the box's or height ≥ the box's:
  the canvas never enlarges it; none covers: the largest within the level), so the car's
  1576×1250 box gets 1080p at high/max; `TubeVideoOut.stream_sizes` lets the settings sheet
  show each level's real size (`quality.ts: pickStreamSize` mirrors the rule); sound AAC `140` (never `-drc`) for files, the
  highest HLS audio id (no codec name, `adapter.py: _acodec`) for HLS; no H.264 at all
  → the best other video, transcoded. Live streams: see below.
- **Following by link**: Settings → Following has a field for a playlist or channel
  link (`useFollowLink`: `/link`, then the follow call); a video link is refused.
- **Send to car** (`app/inbox/`, for every source; docs/profiles.md): `POST /api/inbox/send
  {url}` (a video link, or shared text with links) → the profile's `ProfileInbox` (newest 10;
  `source`, `part`, `part_count` and all the car draws are in the row); `/resolve` = the phone's preview;
  `GET /api/inbox`; `/wait?after=<cursor>` long poll ≤ 25 s, woken per profile by an
  `asyncio.Event` made on the running loop, holding no DB connection while it waits;
  `/{id}/dismiss`. `inbox/links.py: Links` finds the video: YouTube's resolver
  (`tube/links.py`; its errors come through as they are) over all links, then each extension's
  (`add_link_resolver`, 8 s each, a failing one is skipped). The row's key has no source, so
  an extension's id that looks like YouTube's is refused there. 422 `{reason}`: `no_link`,
  `not_video`, `failed`, or `refused` with an extension's own `source` and `code`
  (`LinkRefusedError`), worded by its app half (`inbox.refusal`), else by the error's own
  `words` per language (also the Telegram bot's), else in English. `position_seconds` is read
  anew each time: YouTube's from the history, an extension's from its `add_resume_point`;
  Play starts there.
  **`/api/tube/send` and `/api/tube/inbox…` are aliases for one release** (`tube/inbox_routes.py`,
  not in the schema): open cars run old JavaScript. YouTube's videos only, with the cursor
  of all. Remove them in the release after the next one.
  The PWA manifest
  (`public/manifest.webmanifest`) makes the app a share target (`GET /send?title&text&url`,
  YouTube puts the link in `text`); no service worker (Chrome ≥ 108 installs from the
  menu without one).
  - **Telegram** (`app/telegram/`, docs/telegram.md; `TELEGRAM_BOT_TOKEN`, empty = no loop, no
    card, `/api/telegram/*` 404 but for `status`: `available: false`): the first supported link in a message to the server's bot goes
    through the same `Links.resolve` and `Inbox.send`. `POST /connect` hands out
    `t.me/<bot>?start=<code>` (128 bits, once, 10 min, in memory, `codes.py`); `/start <code>`
    binds the private chat to the profile (one each way; the same code again from a chat connected < 10 min ago says "connected"), `/stop` or `/disconnect` unbinds it, and
    so does the owner's `DELETE /api/profiles/{id}/telegram` (Members).
    Groups and channels are ignored; 10 messages a minute per chat (`limits.py`). The link is
    read again after the lookup, so nothing is written for a profile removed meanwhile. A
    lookup is given up after 30 s without stopping it (someone else may wait for the same load).
    No webhook. Each message is handled on its own: one that fails is logged by type and skipped.
    The offset moves on only after that, so a stop halfway has Telegram deliver them again. Its words are in `texts.py` (the reasons as on the Send page; an extension's
    refusal is its English message). Replies are plain text, with no link preview.
  - Phone: `/send` (`tube-send-screen.tsx`, opened by the share target or with a pasted
    link): the video first (`/resolve`, 0.4 s after typing stops), with its
    source and part when it isn't YouTube's (`SourceBadge`), one big "Send to car", the link
    field, "Sent recently" (waiting / seen in the car). The 422 reasons
    are worded by `sendRefusal`. Signed out, the auth gate signs in at the same
    address, so the shared link survives. The install tip hides in `display-mode:
    standalone`.
  - Car: `CarInbox` (in `App.tsx`, on every car screen, not `/send`, `/settings`,
    `/pair`, `/switch`, `/join` or the player page) runs `lib/inbox-watcher.ts` from
    the inbox's cursor while the page is visible (`visibilitychange` stops it and aborts the wait). Network/5xx
    back off 2 s doubling to 60 s; a 4xx ends the loop (a 401 re-checks the session);
    an empty answer under 1 s waits out the second. A new video → the banner at the top
    of the screen (Play / Open / ×, each dismisses); one sent < 15 min before the app
    opened and not dismissed greets it too. Home's "From your phone" row (and chip)
    after the playlists shows the newest 10, dismissed or not. Play and Open go through the
    video's source (`src/extensions/inbox.ts`); one this build doesn't know isn't shown.
- **Followed playlists** (`tube/playlists.py`): the way in from the phone without a
  Google sign-in: public and unlisted ones (a profile's own private ones are read with its
  Google account, `Playlist.read_via`, see "Google playlists"). Read with `fresh=True` (no cache) whenever home
  opens and the last read is older than `PLAYLIST_FRESH_S` (60 s; home waits ≤ 4 s for
  it), and by the loop. New items get `seen_at = now` (the home shelf is newest first);
  on the first read YouTube's order (oldest added first) is turned into seen times;
  videos taken out of the playlist are dropped.
- **Recommendations** (`tube/recommend.py`): channels watched ≥ 2 times but not
  followed (their newest; early on, the most recently watched channels fill in), followed channels most watched (videos 6–20: the newest are
  in the feed), the two most frequent searches made at least twice within 30 days (`ProfileSearch`,
  last 50 kept; one-off searches are not interests). Round-robin
  (`pick`), nothing watched or already on home, no live. Inputs are read from the
  request's session, all per profile; the YouTube lookups run in a task per profile,
  cached 30 min per profile, invalidated (that profile's) by a follow or a first watch;
  the first ask waits ≤ 3 s.
- **Feed** (`tube/library.py`): followed channels are re-read every
  `FEED_REFRESH_INTERVAL_SECONDS` (and on follow). RSS gives dates but fails for
  minutes at a time (404/500): 3 tries, then the channel's video list (durations, no
  dates) so new videos still appear, ordered by when first seen; dates follow on a later
  refresh. 15 per channel, 60 days kept.
- **Resume**: the player reports progress every 10 s and on leaving (beacon); within
  30 s of the end, or the last tenth of a video under 5 min, counts as finished. Home's "continue watching" (`tube/history.py`):
  unfinished, past 10 s, watched within 14 days, not hidden, newest first, at most 6.
  `POST /history/{id}/hide` (idempotent) sets `hidden_at`; the next progress report for
  that video clears it. `DELETE /history/{id}` forgets it altogether. Measured: ~1.5 s to first frame after Play on a
  prepared video, seeks 1–2 s, A/V within 30 ms, 15–20 s buffered; ffmpeg reads
  YouTube at ~2× real time (one long request).
- **Live streams**: their formats are HLS only (H.264 video-only + a sound HLS with no
  codec name, `adapter.py: _acodec`); `pick_stream(live=True)` takes those, the
  resolver always starts at the live edge, and no progress is recorded.
- **Captions** (`tube/captions.py`): `pick_tracks` offers uploaded tracks in the video's
  language and the app's (ordered), else YouTube's `-orig` automatic track; automatic
  translations (`tlang`) are left out (YouTube answers servers 429). The server fetches
  json3 only from `www.youtube.com/api/timedtext` (`urls.py: is_youtube_caption`),
  `parse_json3` → cues, cached an hour; `GET /videos/{id}/captions/{track}`. The player
  draws them (`player/captions.ts`, `PlaybackSource.captions`): choosing a track never
  reconnects the stream; the language is remembered (`backseatfin:captions`).
- **A source's own overlay** (`player/overlay.ts`, `PlaybackSource.overlay`; YouTube has none):
  the page places its box in the picture's free band (`bandOf`: under the top bar, above the
  middle buttons, not in the black bars; the same with the controls shown or hidden), passes on
  the video's clock, and draws its switch and options in the settings sheet. Off by default; off, or
  without one, there are no listeners and no animation frames. Everything that leaves the page
  goes through `page.ts: letGo`, which stops it. One that throws is removed.
- **Play-through**: video and player URLs carry `list` (`playlist:<id>` in YouTube's
  order, `shelf:<id>` = a followed playlist's home row, newest first; an old `later` link has no next: `/next` answers null). At the
  end the player asks `GET /next?list&after` and shows "Up next" (`player/up-next.ts`,
  8 s); the next video's back goes to its page with the same list. **"Play next at once"**
  (`player/next-now.ts`, the settings sheet, `backseatfin:next-now`, off by default) has no card:
  `/next` is asked 20 s before the end and its answer's `prepare` called once (YouTube: `GET
  /videos/{id}`, so the server has extracted it; an extension's own), then the next plays at the
  end. What the card would say about the list goes along in sessionStorage, for the
  next page's exact address only (any other page drops it: another list), and shows there for 8 s (`up-next.ts: createEndToast`, from `listEndFor`). A replay or a seek after
  the end stops it. A video of the list
  that fails (load error or stream error) offers "Play the next one" (`offerNext`; an
  extension's load error too, from its player module's `upNext` export): a
  button, never an automatic skip (owner's choice). Playlist entries with no title
  (videos YouTube hides as unavailable) are dropped in `adapter.py: _is_video`.
- Frontend: `features/tube/` (`api/` hooks + `keys.ts`, `components/`, `lib/` with its
  own five-language string table `strings.ts` and `format.ts`), screens
  `tube-*-screen.tsx`. A card clicked in a list seeds its video page (`tubeKeys.card`)
  so the page draws at once while the details load.
  - Source switch (`components/source-switch.tsx`, only with an extension's source): links in one
    pill, all names visible. The one tapped is kept in `backseatfin:source`
    (`extensions/last-source.ts`), and `main.tsx` starts a freshly opened bare `/` there with a
    replace; never another address, a reload, Back, or a page load from a page of ours (the
    referrer, or the player's own word: `player/returning.ts`). Every source's home is a
    `components/home-page.tsx: HomePage` (frame, name, switch, chips, actions, Settings), so the
    switch never moves when tapped. With the switch the name is "BF" under 1024 px, and on a
    phone the bar has two rows.
  - Home: one sticky bar (name, `SectionChips` from `components/`, a small `SearchPill`, settings); every
    shelf is one swipeable row (`Shelf`), Continue watching first, "From your phone"
    after the playlists. A chip jumps to its
    shelf, and the chip of the shelf in view is highlighted (`components/use-section-spy.ts`).
    The × on a Continue card is `POST /api/tube/history/{id}/hide` (gone until played
    again).
  - Video page: a short strip (small picture, title, channel, Follow), the Play /
    Resume row, then `VideoTabs` (Chapters first when there are any,
    Description, More from this channel), so all of it fits the car's first screen.

## Google playlists

Optional (`docs/google.md`; design and API: `docs/design-google.md`,
`docs/design-own-playlists.md`). A profile connects its own Google account and can follow
its own playlists, private ones too; for each followed playlist that account owns, "remove after
play" takes a video out of it on YouTube once watched, and the app can remove one by
hand, with Undo.

- **The official YouTube Data API v3 with OAuth 2.0, not cookies.** The "no YouTube
  cookies" rule (Forbidden) still holds. Playback and browsing are unchanged and
  anonymous (the one exception: reading the profile's own private playlists): yt-dlp and
  the stream path never see the token, and nothing Google-account related is ever used to
  play. `tube/google_adapter.py` is the only file calling Google.
- On only with all four of `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
  `GOOGLE_REDIRECT_URI` (`https://<admin host>/api/google/callback`) and
  `TOKEN_KEY` (32 bytes urlsafe base64, `backseatfin-keygen`; its old name `GOOGLE_TOKEN_KEY` is
  still read when `TOKEN_KEY` is empty, `Settings.secrets_key`; both set and different: a
  warning at startup); else
  `container.google_service` is None, `/api/google/status` says `available: false` and
  the other routes 404 (a video's `removals` answer `[]`).
- Code: `google_ports.py` (`YouTubeAccountPort`), `google_adapter.py`,
  `google_service.py` (connect, tokens, ownership), `google_removals.py` (queue, by hand,
  Undo), `google_batches.py` (several at once, and their Undo), `google_playlists.py` (listing and reading own playlists), `google_reads.py` (who
  sees a private one, what it needs, what goes when), `google_titles.py`, `google_routes.py`, `google_schemas.py`; the encryption is `core/secrets.py`.
- Connect: `POST /api/google/connect` → Google's URL, scope `youtube.force-ssl` only,
  `access_type=offline`, `prompt=consent`, PKCE S256; the state (128 bits) is in memory,
  10 min, one use, bound to the profile. `GET /api/google/callback` needs no sign-in and
  always redirects to `/settings?google=connected|failed|denied`: never 401/403.
- Tokens: the refresh token is in `GoogleAccount.refresh_token_enc` (`core/secrets.py`: AES-GCM, random
  nonce per write, the profile id as associated data); access tokens in memory, refreshed
  < 60 s before expiry. `invalid_grant` → `needs_reconnect`, nothing retried until the
  profile reconnects. Google's refusals are 409 (`not_connected`, `reconnect`,
  `not_owned`, `not_found`) or 503 (`quota`, `unavailable`) with `{detail: {reason,
  message}}`.
- Ownership: `playlists.list(id=…)` `snippet.channelId` == the account's channel
  (`channels.list mine=true` at connect), cached 30 min per (profile, playlist); one call
  for all of `/following`. A 403 later turns the switch off.
- Own playlists: `GET /api/google/playlists` is the list to pick from (cached 5 min). A
  followed playlist is read anonymously unless it's the profile's own **private** one:
  `read_via` `google`, `reader_profile_id` = whose account (`PlaylistLibrary.follow` decides;
  `refresh_playlist` follows a playlist made private or public later; made private, followers
  without that account stop following it, so that's decided on a fresh list, never the cache).
  Never leave a write uncommitted across an `await`: SQLite's write lock would be held while
  Google answers. `added_at` = the seen time; ≤ 200 items, ~2 quota
  units per 50; private, deleted and unavailable videos are dropped.
  `needs_google` (`connect`/`reconnect`/`not_in_account`) on the home shelf and in
  `/following` says why one can't be read; such a shelf stays with no videos.
- In the app: `FollowingCard` lists the account's own playlists first (`own-playlists.tsx`,
  each only there, rows keep their place while on screen), then the link field and the rest.
  `needs_google` is a line leading to `/settings#google` (`google-line.tsx`); a `null` title
  reads "Private playlist" (`format.ts: playlistTitle`; the player's own i18n).
- Remove after play: a video turning finished (`core/watched.py: is_finished`, also for extensions, false → true,
  wherever it was played) queues a `PlaylistRemoval` for each of the profile's followed
  playlists with the switch on that hold it (`PlaylistItem`); the local row goes at once
  (and a pending removal keeps it out on re-reads). Run at once in a task, retried by
  `FeedRefreshLoop`; 5 tries; quota → next midnight Pacific. The player learns of it from
  `GET /api/tube/videos/{id}/removals` (last 6 h) and undoes with
  `POST /api/tube/removals/{id}/undo` (re-inserted at the kept `position`).
- By hand: `DELETE /api/tube/playlists/{id}/items/{video_id}`, synchronous; an error
  changes nothing. `GET /videos/{id}?list=` says `list_owned`.
- The end of a video in the player: `player/list-end.ts` (`ListEnd`) is what `up-next.ts` shows for
  any source. YouTube's is made by `own-playlist.ts`, an extension's is `PlaybackSource.listEnd`
  (`extension.ts: listEndOf`). No answer: it says that it isn't known, and the
  button stays (Undo too, unlike `RemoveOne`): `remove` and `undo` must both be safe to ask twice.
- **Several at once** (`google_batches.py`; the playlist page only): `POST
  /api/tube/playlists/{id}/items/remove {video_ids}`, 1–50 different ids (else 422), one
  after the other inside the request (it goes on when the browser leaves), the removal
  lock taken per video. Per video: `removed`, `already_gone` (not there any more, or
  queued by the switch; counts as removed, but Undo doesn't add it), `failed` + `reason`,
  `not_tried`. `quota`, `not_owned`, `reconnect`, `not_connected`, or Google not answering
  3 times in a row end it (`stopped`): 200 when anything was removed, else that 503/409.
  Each removed video is a `PlaylistRemoval` with the batch's `batch_id`. `POST
  /api/tube/removals/batches/{batch_id}/undo` runs the single undo over them, **the last
  removed first**: a `position` was read just before its video went, so only that order
  puts them all back in place. `GET /playlists/{id}/batch` = progress (in memory, from before
  Google is asked whose the playlist is), asked once a second. Quota: ~51 units a video, so 50 and their Undo are half of a day's 10,000.
  Both requests can outlast a proxy's 60 s: `nginx.conf` gives them 10 min. No answer
  anyway (a proxy's 502/504/408/524, a dropped connection, a bare 5xx): the page says so and is
  read again once `/batch` says it's over (no Undo).
  - The page's `owned` shows "Select" and "Remove watched (N)" (`finished`: the listed
    videos watched to the end, most recently watched first, so the first 50 go). The page
    on screen changes by the results, it isn't read again (YouTube could still give the
    old list); the server's cached copy is dropped on every change
    (`TubeService.forget_playlist`). Undo stays while the page is open
    (`components/removal/`).
  - **`components/removal/` is for any source** (also stable for extensions): several at once,
    one with Undo, the "after watching" switch. It gets the source's operations and its words
    for its reasons (`reasons`) and, when its list isn't a playlist, its own texts (`words`), and knows nothing of YouTube or Google: that is in
    `features/tube/api/use-playlist-batch.ts`, `use-playlist-edits.ts` and
    `lib/google-errors.ts: googleReasons`. Its own strings are in `lib/i18n.ts`.
- Disconnect (`POST /api/google/disconnect`; the owner: `DELETE
  /api/profiles/{id}/google`) and profile removal (`container.remove_profile`) revoke at
  `oauth2.googleapis.com/revoke`, turn the switches off, delete the row, every `PlaylistRemoval` of the profile, and the items and titles of the
  private playlists read with it (`forget_reads`, also when another account is connected; the
  follow stays, `title` is null in the API). Reads that keep failing lose them 29 days after
  the last one that worked (`prune_reads`).
  `FeedRefreshLoop` deletes removals after 29 days (YouTube API Services allow 30; `DROP_AFTER_DAYS`).
- The channel's name is API data too (`google_titles.py`, same loop): re-read after 25
  days, dropped (`channel_title` "", API `null`) after 29. The channel id stays.

## Emby and Jellyfin without a server

- **Which browsers:** the plugin setting `CarHostnames`. Set → only requests for those
  hosts get the script tag (like Emby's car host). Empty → every page gets it with
  `data-mode="opt-in"`, and `inject.js` only acts where `localStorage['backseatfin:car']
  === '1'`, which `/BackseatFin/car` switches. Never on by default anywhere else: phones
  and computers keep Jellyfin's own player. `/BackseatFin/car` is served with
  `<meta name="backseatfin-host" content="opt-in|car|none">` (`HostMode`), so on a car
  hostname, or on another host while hostnames are set, it says so instead of offering
  a switch that would do nothing.
- **Hand-off:** the same `inject.js` as Emby (the two web apps share their ancestry:
  `ApiClient`, `video.htmlvideoplayer`, `/Videos/{id}/…` URLs). Jellyfin's routes are
  `#/video`/`#/queue`; its own HLS player writes item ids as dashed GUIDs. `inject.js`
  finds the player next to itself (`new URL('play', import.meta.url)`).
- **Player:** `sources/mediaserver.ts` calls the server's API from the browser with the
  viewer's session (inject.js leaves `{token, userId}` in sessionStorage; else the web
  app's `jellyfin_credentials` / `servercredentials3`), as its own device
  (`backseatfin:device`, so stopping our transcodes never touches the web app's). Emby
  and Jellyfin differ only in that storage key: same `Authorization: MediaBrowser …`
  header, `/Users/{user}/Items/{id}`, HLS parameters, `ActiveEncodings` and
  `/Sessions/Playing`. The server checks every request itself; nothing of ours sees the
  token. Emby 4.8 at 1.5 Mbps sends 1280×532 H.264 Main with B-frames; a first segment
  mid-film with PGS burned in took ~4.4 s, then ~0.4 s each.
  - Stream = `/Videos/{id}/master.m3u8` with `VideoCodec=h264`, `AudioCodec=aac`,
    `MaxAudioChannels=2`, `SegmentContainer=ts`, the level's bitrate, `MaxWidth`/`MaxHeight`
    = the level's box capped to the screen, and for an *image* subtitle
    `SubtitleMethod=Encode` (burned in). **Text subtitles are never burned in**: to burn
    an embedded one, the server's ffmpeg (`subtitles=filename=<the mkv>`) reads the whole
    file before the first frame, at every start and seek (33 s for a 1.9 GB mkv on the
    NAS disk, 0.3 s without). The page draws text subtitles like YouTube's
    (`captions.ts`, plain lines; ASS styling dropped on purpose), from:
    - **Emby** (`subtitlesInStream`): `SubtitleMethod=Hls&ManifestSubtitles=vtt&
      SubtitleStreamIndexes=<i>`. The same ffmpeg maps the track to segmented WebVTT
      (`hls1/subs/<n>.vtt`, 3 s each, cue times = media seconds), so nothing extra reads
      the file. The master playlist's `#EXT-X-MEDIA:TYPE=SUBTITLES` rendition →
      `hls-engine` fetches subtitle segment n once video segment n+2 is in
      (`SUBTITLE_LAG`: Emby completes one only after the next video segment) →
      `onCues` → the `cues` event → `captionLayer.add`. Part of the transcode, so
      switching the track starts a new stream.
    - **Jellyfin** (`captions`): it has no in-stream text for embedded tracks, so
      `/Videos/{id}/{source}/Subtitles/{i}/0/Stream.vtt` (extracted once by the server,
      the first time while the film plays). Not part of the transcode: switching needs
      no new stream.
    Verified on a throwaway local Emby 4.8.3 (`emby/embyserver` + the test media, car
    host = the `frontend` image with `EMBY_URL`; open it as `localhost` for WebCodecs).
    No subtitle burned = **no `SubtitleStreamIndex` at all**: Emby 4.8 looks `-1` up as a
    stream, finds none and falls back to the *first* subtitle stream (burned in).
  - **Quality levels are sizes** (`quality.ts`, `PlaybackSource.levels`). Both servers pick
    the picture *width* from the bitrate (an explicit `Width` is ignored), with different
    tiers: Emby 4.8 gives 720 wide under 3 Mbps, 1280 from 3, 1920 from 4; Jellyfin 12
    gives 960 under 1.5, 1280 from 1.5, 1920 from 2.5. So `MEDIA_SERVER_LEVELS` asks each
    for the bitrate that buys the level's width (Emby "Standard" = 3 Mbps). The settings
    sheet shows each level's real size in this window, bitrate and GB per hour.
    Jellyfin refuses `StartTimeTicks` on segments: the playlist covers the whole film, and
    the `hls` engine starts at the segment holding the position (`#t=` on the URL).
  - One `PlaySessionId` per choice of tracks/quality/size: seeks reuse it (Jellyfin
    restarts its encoder at the requested segment); a new choice gets a new one, and the
    old transcode is stopped (`DELETE /Videos/ActiveEncodings`). Leaving stops it too:
    the page pauses (aborting fetches) *before* reporting, or an in-flight segment
    request would restart the encoder.
  - Progress: `/Sessions/Playing` (+ `/Progress`, `/Stopped`) in ticks, `keepalive`
    when leaving.
  - No JSMpeg fallback without the server (nothing to transcode MPEG-1): without
    WebCodecs the page says so.
- **Who transcodes** (`player/start.ts`, Emby only): the page probes `health` next to
  itself (the car host's `/car/health`). With the server there, `transcoder.ts` picks:
  `auto` (default) = the server for Dolby Vision with no base layer (profile 5: Emby's
  `ExtendedVideoSubType` `DoviProfile50`, i.e. compatibility id 0; Jellyfin's
  `VideoRangeType` `DOVI`) or without WebCodecs, Emby otherwise. HDR10, HLG and DV 7/8
  (HDR10 base) play fine through Emby, which starts faster and draws text subtitles at
  once (owner, 2026-11-24: a DV 8.1 episode on the server started slowly and its
  subtitles waited minutes for extraction); `server` / `backseatfin` force one (localStorage
  `backseatfin:transcoder`). The settings sheet offers the choice only when the server
  answers; switching reloads the page at the current position with the same tracks.
- **`hls` engine** (`engines/hls-engine.ts` + `hls.ts`): master → first variant → media
  playlist (cached per URL, so a seek costs one segment request); segments fetched one
  at a time and streamed into the demuxer, at most `MAX_AHEAD_S` (20 s, like the WebSocket's flow control) ahead of the clock.
  A failed segment is retried in place only before any of its bytes arrived and only
  for transient errors; otherwise the player reconnects in place (`network`) or shows
  the error (`connection`, e.g. 401, 500).

## The Emby car host hand-off (how the car plays Emby)

1. The car host serves Emby's `index.html` with
   `<script type="module" src="/car/inject.js">` added. Nothing else about Emby
   changes, and Emby's other addresses and apps are untouched.
2. `inject.js` patches the `src` setter / `setAttribute` of **`video.htmlvideoplayer`
   only** (Emby's main player; theme/backdrop videos never trigger), plus XHR/fetch for
   HLS while that element exists.
   - The first playback URL gives the item, the start (`#t=` or `StartTimeTicks`), and
     Emby's chosen `AudioStreamIndex`/`SubtitleStreamIndex`. A text subtitle the web
     app would show itself isn't in that URL, so `inject.js` also notes the tracks of
     the last PlaybackInfo with `IsPlayback` not false (Emby: query; Jellyfin: JSON
     body, indexes as strings) and fills in what the URL lacks for the same item. The
     web app sends look-only PlaybackInfo (`IsPlayback=false`, no tracks) right after
     Play; those are ignored.
   - It stores `{token, userId}` from Emby's global `ApiClient` in sessionStorage and
     opens `/car/play?item&t&audio&sub&back&embed=1` as a **full-screen iframe layer
     over Emby's page**, then steps Emby back out of its own (empty) player route with
     `history.back()`.
   - The player's Back posts `backseatfin:close` to the parent, which removes the layer,
     so Emby is exactly where it was and never reloads.
   - Emby's own HLS playlist request is held (opened but never sent; fetch never
     resolves) until Emby aborts it. That keeps Emby from starting a server-side
     transcode per hand-off. Answering it with an empty playlist made Emby's player
     throw instead.
   - If `ApiClient` has no session, playback is left alone.
   - **Hosted player** (docs/emby.md "no files at all"): inject.js loaded from GitHub
     Pages (`site/emby/`, published by release.yml) finds the player next to itself on
     another origin. Then the layer URL carries `server=<Emby origin>` (an origin only,
     `params.ts: serverOrigin`), the session never goes into sessionStorage or a URL: the
     player posts `backseatfin:ready` to the parent (that origin only) and inject.js
     answers `backseatfin:session` to the player's origin only (`player/hosted.ts`), and
     the player calls Emby at that origin (`HostedServer`; Emby allows CORS, also for
     keepalive requests). No BackseatFin server in that mode. Chrome's Private Network
     Access blocks Pages → a private address ("Permission was denied for this
     request"), so the Emby hostname must resolve publicly; the e2e uses the real
     tv host with `INJECT_SRC` rewriting the script tag (emby-hls-check.mjs).
   - A playback already handed off (same `PlaySessionId`) never opens the player again:
     the web app's player can outlive our layer and retry its held request seconds later.
3. With the server transcoding (`sources/backseatfin.ts`), `play.html` POSTs the token
   to `/api/auth/player-session` (token only in the body).
   Emby verifies it (`GET /Users/{id}` with it), and the page gets `bsf_player`
   (HttpOnly, 12 h sliding, in memory). That cookie authorizes the stream WS and
   `/api/emby/*` only, never admin routes.
4. **The player page** lives in `frontend/src/player/` (design and measurements:
   `docs/player.md`). It's framework-free (no React or Tailwind), because it runs in
   the car for hours and will also ship as a standalone plugin.
   - **Shape:** an entry (`player/main.ts` for Emby, `player/jellyfin-main.ts`, both via
     `start.ts`) builds a `PlaybackSource` (`source.ts`: the item, its
     tracks, `streamUrl()`, `headers()`, `report()`, optional `prepareSubtitle()`) and
     hands it to `page.ts: mountPlayer`, which puts `<car-video>` under Media Chrome
     controls. Nothing in `page.ts` knows which server it is. ~45 KB gz of JS + CSS.
   - **`<car-video>`** (`car-video.ts`) is a media element: `play()`, `pause()`,
     `currentTime`, `duration`, `paused`, `ended`, `volume`, `muted`, `seekable`,
     `readyState`, `error`, plus the standard events, so any media UI can drive it.
     - It knows nothing about Emby: the page gives it `source = {url(start, engine),
       duration, start}`.
     - Pause, seek, quality and track changes all reconnect with new params (the page
       calls `reload()` after changing what `url()` encodes).
     - Seeks while playing settle for `SEEK_SETTLE_MS` (300 ms) first, so dragging the
       bar or tapping +60 s three times opens one server stream.
     - A seek forward that lands inside what's already received (a "+10 s" tap) needs
       no stream at all: the engine's `skipTo` (`webcodecs-pipeline.ts: jumpTo`)
       restarts decoding at the last keyframe at or before the target, drops what comes
       out before it, and holds the clock and sound until the target's picture is ready:
       it lands exactly. Both decoders are reset (Chrome's AAC decoder otherwise stamps
       its output by counting on from the skipped input, and everything was dropped as
       past). It only uses the buffer that's there anyway (kept compressed), so it
       costs no memory; it refuses when less than `SKIP_MIN_LEFT_S` (2 s) would be
       left, or while paused.
     - **A seek back within the last `KEEP_BEHIND_S` (20 s) played** (a "−10 s" tap)
       needs no stream either: the pipeline keeps what it handed to the decoders,
       *compressed* (`pastVideo`/`pastAudio`, from the keyframe before that point on,
       not before where the stream was asked to start), and `jumpTo` puts it back in
       front of `pending` and decodes again from the keyframe at or before the target.
       ≈ 2 MB at 480p, 7 MB at 1080p (owner OK'd ~10 MB); decoded frames are never kept.
       Measured on prod (480p): −15 s lands exactly, sound on at once, A/V within 10 ms.
     - A stream started mid-film (copied H.264) has its picture from the keyframe
       before `t` and its sound from `t` exactly. The pipeline waits for the first
       sound before starting the clock and skips the picture before it (`jumpTo`,
       ≤ `MAX_PREROLL_S`), so playback starts at `t` with sound. Before, the car
       showed up to a few seconds of earlier picture in silence, with the time display
       ahead by that much.
     - **Waiting for data** (`REBUFFER_S`): when the clock passes the newest frame
       received (the network slower than the stream), the pipeline stops the clock like
       a pause and goes on once 2 s are buffered again; `<car-video>` reports
       `buffering` with 'waiting'/'playing' and the loading box shows. Before, the clock
       ran on: every frame that trickled in was late (7 fps in the car, 2026-10-23), the
       sound was dropped as past, and the stats blamed the decoder (`diagnose.ts` now
       checks an empty buffer first). Data still arriving keeps the stall watchdog quiet.
     - **Quality advice** (`quality-advisor.ts`, a button, never a switch by itself,
       like "play next"): two waits for data within 90 s, or one of 5 s, offers the
       highest lower level that fits 80% of the measured link; after taking it, "back
       to …" is offered once the link carries the next level ×1.5 in 3 measurements
       with no wait for 2 min (counted from the step down too), never above the level
       before. Not saved as the viewer's choice; a manual pick resets it. A "lower" hint
       is withdrawn (not snoozed, its waits forgotten) once playing again with ≥ 15 s
       buffered: the network caught up, so it was a bad patch of road (seen in a
       simulated 30 s at 300 kbps: the hint outlived the patch by 20 s). The link rate
       (`networkKbps`) is measured by the inputs while actually fetching: HLS segment
       transfers summed until ≥ 1 s or 1 MB, or WebSocket stretches the server isn't
       held (≥ 4 s, or ending at a hold with ≥ 1 s or 1 MB).
     - **Probing** (`StreamEngine.probe`, on while `advisor.probing()`: stepped down and
       below the level before): the input buffers `PROBE_EXTRA_S` (10 s) more, so each
       refill is a burst long enough to measure what the link can do. What it fetches
       plays next anyway: no filler data, no mobile data spent for nothing. At a lower
       level a normal 15 → 20 s refill is over in well under a second and measured nothing.
     - The start lead counts as met when the decoded-frame cap is full: at 60 fps the
       24-frame cap holds 0.4 s < `START_LEAD_S`, so every start used to wait out
       `START_MAX_WAIT_MS` (1.5 s).
     - 4 s with no new frame means the end (within 10 s of the runtime; under 100 s, in its
       last tenth, at least 2 s: `endSlack`) or a dropped connection, which resumes in
       place. 20 s without a first frame is an error.
     - **Loading box** (`player/loading.ts`): while waiting for a picture (start, seek,
     rebuffer, reconnect) the page shows what it's doing and for how long (server
     preparing / receiving / buffering / reconnecting, from bytes and frames so far), the
     speed against what the level needs, data and buffer, the HLS segment wait, quality
     and position; refreshed every 0.5 s. Replaces the one-line "Loading…".
   - **Pause holds the stream** (engines with `pause()`/`resume()`: WebCodecs, HLS):
       the clock freezes and everything buffered stays, so play() continues at once with
       no new request. Seeking, a new choice (`reload()`) or leaving (`stop()`) let a held
       stream go.
     - **Our server's stream (WebCodecs) is one long WebSocket, kept healthy by the
       client** (`webcodecs-engine.ts`):
       - Flow control (`flow=1`): the server sends unpaced (no `-re`) and the client says
         `hold` above 20 s buffered and `go` below 15 s (text frames; the server stops
         reading ffmpeg, whose pipe then fills and it waits). JSMpeg stays paced.
       - Byte acks: the client sends `ack <bytes received>` every 128 KB, and from the
         first one the server keeps at most `SEND_WINDOW` (1 MB) unacknowledged
         (`stream/routes.py`). Without it "hold" lagged the proxies' and kernels' socket
         buffers and the buffer reached 30–70 s instead of 20 s; it also makes each
         burst after `go` start from an empty pipe, so it measures the link honestly.
         Older clients send no acks and aren't limited.
       - Data watchdog: no bytes for 5 s while expecting some (not held) = stuck (mobile
         networks hang without closing). The socket is dropped and a new one opened
         **spliced** onto the buffer (`pipeline.splice()`, `engines/splice.ts`), so
         playback doesn't stop. It starts (`t`) where the received *sound* ends, and its
         first sound is placed exactly there; its picture (copied H.264: from the
         keyframe before `t`) takes over at its first keyframe after what the decoder
         already has. Never a jump in the sound fed to the decoder: Chrome's
         `AudioDecoder` ignores input timestamps after the first and counts on, so a
         jump shifted all later sound (placing the new stream by its keyframe left a
         gap of up to a GOP: every buffer was then "past" and dropped, sound gone with
         the picture playing, until a seek; the owner's "no sound a while after
         resuming a long pause", 2026-11). Any jump that still happens re-times the
         decoder with a `flush()` (stats: `audioJumps`). Retried every 2 s; if the
         buffer runs out first, car-video's stall/outage handling takes over.
       - Paused: the stream is kept (held) for 60 s, then closed to free ffmpeg; play()
         continues from the buffer and splices a new stream on with 10 s left.
       - A clean close (1000) after data = the server finished the film: nothing retried.
       - Tested through toxiproxy: 15 s of a hung connection, 40 s at 1 Mbps, a 30 s cut —
         no second without progress.
     - HLS (Jellyfin) is segments of 3 s, up to 9 s ahead; a segment with no bytes for
       5 s (15 s before its first byte) is aborted and fetched again, skipping the bytes
       already pushed (segments are files on the server, the same bytes each time).
     - Network outages are not errors. A close without a server reason, or a hung
       connect (8 s per attempt), retries every 2 s at the same position and says it's
       reconnecting. It only gives up after 90 s. A close *with* a reason (the server
       refused) shows the error at once.
     - A WebCodecs *decode* error falls back to JSMpeg once, on a fresh canvas (a
       canvas can't switch from 2D to WebGL). `stats()` returns the engine's counters
       for tests.
   - **Media Chrome** (MIT, web components, `media-chrome/dist/...` imports):
     - It provides the controller, play button, time range and time display. We
       provide the back button and title (top), skips −60/−10/+10/+60 s around play
       (centre; ±10 lands in the buffer or the kept past, so it needs no stream, ±60
       reconnects), a stats button and a settings sheet (bottom right). The sheet has
       option buttons in even grid columns (48 px, compact on owner's request) for
       quality (size and Mbps per level), audio, subtitles and, on Emby with the
       server, the transcoder; then the car media buttons switch (with "Use the
       microphone" under it while it's on). Media Chrome's own
       menus are desktop-sized.
     - **Car media buttons** (`car-buttons.ts` + `car-mic.ts`, a switch in the sheet,
       **off by default**, remembered in `backseatfin:car-buttons`): the car's media
       card and its play/pause buttons. **The microphone isn't used by default**: current
       Tesla software shows the card for the loop and the session alone (confirmed in the
       car, 2026-12-22); older software showed it only while the page held the microphone open.
       **"Use the microphone (older car software)"** (`backseatfin:car-mic`, shown under the
       switch while that's on) is the compatibility mode for those cars, **off by default**:
       `1` = on, `0` or nothing = off. (Until 1.7.2 it was on by default and only `0` was
       stored, so whoever was on the old default is off now.) Its note says it's only needed
       if the card doesn't appear without it, that the microphone stays open while the
       player is open, and that nothing is ever recorded, listened to or sent. Off
       (`useMic(false)`): an open microphone is closed at once, one being asked for closes on
       arrival, and `car-mic.ts` isn't touched (no hold made, no getUserMedia, no permission
       read; at load, on a tap, on switching on or back from the bfcache); everything
       else works the same. On asks like switching on. Confirmed in the Tesla
       with the microphone (1.6.0, 2026-12-21): the card appears with no tap, its bar
       follows the video and stands still while paused, previous/next jump −10/+10 s,
       and Back in Emby takes away the card and the microphone indicator. Switched on, it:
       - loops a hidden 10 s 25 Hz tone at −60 dBFS (generated WAV; all-zero counts as
         silent) on one `<audio>` for the page's life, and sets the Media Session on it:
         title, server, artwork as a data: URL (Emby/Jellyfin `Images/Primary` of the
         series or item with the auth header; YouTube's thumbnail through
         `/api/tube/image`), album "BackseatFin". playbackState stays `playing` the
         whole time the switch is on, whatever the video does (Chrome offers controls
         only for a playing session); every handler is set (play, pause, stop, prev/next
         = −10/+10 s, seekbackward/seekforward, `seekto`), and `play` and `pause` both toggle (the card only ever sends `play`);
         metadata/handlers only after play() resolves; set again when another media
         element on the page stops and once the microphone is granted. A native pause
         of the loop counts as a press and is re-played 300 ms later, at most 5 times in
         30 s.
       - **sets the video's position** (`car-position.ts`: `setPositionState` on the same
         session): without it the card's progress bar follows the 10 s loop. Set on
         start, pause/resume, seek, waiting for data and whenever the session is set
         again, never per frame; cleared on switch-off and `detach()`. The session says
         `playing` through a pause, so a paused or waiting video is held still with
         `HOLD_RATE` (1e-6): rate 0 throws a TypeError, a tiny one publishes a position
         that doesn't move (Chromium 153, read over MPRIS; the Tesla reads it too). Live or unknown length = an
         infinite duration; clearing would bring the loop's bar back.
       - **flashes each seek from the car** (`seek-flash.ts`, through `onCarSeek`; never for
         taps on the screen): one badge for 0.75 s, −10 s left, +10 s right, a bar seek's
         target time on its side; presses the same way add up. Above the skip row while our
         controls show. None for play/pause: a paused player always shows its controls, so
         the play button itself is the feedback. CSS opacity/transform only, a plain fade
         with `prefers-reduced-motion`, `pointer-events: none`, under the stats panel and
         the sheet.
       - **takes a lone `seekto` ~0 as "previous"** (`car-seekto.ts`): −10 s when more than
         15 s in and not part of a drag (`fastSeek`, or a different `seekto` within 2 s);
         any other `seekto` is a real seek. In the car the first press of previous did
         nothing (1.7.x, 2026-12-22), probably a "restart this track" sent as `seekto` 0; that
         is **not confirmed yet**: the stats panel's `last` line shows what arrived.
       - with "Use the microphone" on, **holds the microphone open** (`car-mic.ts: holdMic()/releaseMic()`):
         `getUserMedia({audio: true})` synchronously in a tap, right after the loop's
         play(): on switching on, and on the first tap with the switch already on. At page
         load (and back from the bfcache) it's opened without a tap only when the
         permission, read anew, is `granted`, so no prompt can appear: every video is a
         new page, and the card stayed away until a tap. A failure there doesn't count:
         the first tap still asks. Held while the switch is on; every
         track stopped on switch-off, `stop()`, Back and `pagehide` (`detach()`).
         Reopened per page (each video's player page). A failure in a tap (denied, dismissed, no device;
         `unavailable` = no mediaDevices, i.e. not a secure context) is recorded by name
         and never asked again on taps of that page; switching on asks again, unless the
         permission reads `denied` (then nothing asks at all). **The stream is only
         opened and its tracks stopped: never read, attached (`srcObject`), piped to an
         AudioContext, MediaRecorder or WebRTC, processed or sent; `car-mic.ts` has no
         network code** (a test checks its source, another that nothing touches the
         stream). With either switch off, nothing about the microphone is touched.
       - Chrome routes a tab's one media session to the *top* page, so in Emby's layer
         (same origin) the loop, the session **and the microphone** live in Emby's page:
         when touching `window.top.document` works (never keyed on a hostname), the
         element comes from the top's document, its blob: URL from the top's `URL`,
         metadata from its `MediaMetadata`, getUserMedia from `top.navigator`, and one
         element is kept on the top window (`__bsfCarLoop`) across hand-offs. Back and
         `pagehide` `detach()`: stop the mic's tracks (they live in the top page), pause
         the loop, remove our listeners, clear handlers/metadata, state `none` (else
         the tone and the mic go on under Emby); `pageshow` from the bfcache
         `revive()`s. Emby sets the session for its own player, so ours is set again
         after play(), on the loop's `play`, 0.5/2/5 s after starting and on each video
         play/pause. Cross-origin top (hosted player) or a top-level page: all local. In
         Chromium a same-origin iframe without `allow="microphone"` is allowed the mic
         too (the policy's default is `self`).
       - The stats panel's `car media` lines: on/off, mediaSession, iframe or top page,
         host top/frame, whose metadata the session holds now; play() result or error
         name, loop playing/paused, the declared state, `mic perm granted · gUM ok ·
         open 3s` (or `closed 8s ago`, `never opened`, the error name; `mic –` before
         the switch was ever on; `mic off` with "Use the microphone" off, the default); the actions received (counts, car pauses and re-plays); `last` = the last 5 with their details and the time; the position state as last set
         (`position 1:40 / 10:00 · rate 1`, `(held)`, `live`, `cleared` or the error name).
       - **Ruled out** (1.2.1–1.2.6, each tried in the car, none brought the card): the
         silent loop + Media Session alone; an audible synthetic tone before it (0.4 s,
         1/2/3/5 s) and as a continuous audible loop beside it; a real decoded mp3 clip;
         the microphone opened for 2 s and closed. Only the microphone *held* open
         brought the card: the Tesla software of the time required an active microphone
         capture; current software shows it for the first of these. The
         reference app's card (shown only in its Live mode, which holds the mic) is
         itself flaky. Details in docs/player.md.
     - `gesturesdisabled`: a tap never toggles play.
     - Touch taps show and hide the controls (3 s autohide). Hidden controls are
       opacity 0 in Media Chrome, so CSS turns their pointer events off. A tap that
       wakes the controls swallows its trailing click, which would otherwise hit the
       play button that just appeared under the finger.
   - **Language** (`player/i18n.ts`; the admin site shares its saved choice): English,
     Chinese, Spanish, Japanese, Korean and German. It defaults to the browser's language (else
     English), or the YouTube app's picker when set (localStorage). The player has no
     picker of its own (it crowded the settings sheet). Media
     Chrome has labels for en/zh/es/de only; ja/ko fall back to English there (aria labels). Engines
     and `<car-video>` report technical English detail plus a reason
     (`decode`/`refused`/`timeout`/`outage`, with the WS close code), and the page
     words it. Server close reasons and subtitle errors are English.
   - **Engines** (`player/engines/`, one `StreamEngine` interface): `pickEngine()`
     chooses `webcodecs` when `VideoDecoder` supports `avc1.640028` and `AudioDecoder`
     supports AAC-LC, else `jsmpeg`; `?engine=` forces one. `webcodecs` (our server's
     WebSocket) and `hls` (a media server's HLS) are inputs to one decode pipeline,
     `webcodecs-pipeline.ts`.
   - **WebCodecs pipeline:**
     - The stream is `format=h264ts`: H.264 High 4:2:0, no B-frames, 2 s GOP, AAC-LC
       48 kHz, MPEG-TS, with `-readrate_initial_burst 2` so the client starts with a
       buffer.
     - `engines/mpegts.ts` demuxes it (PAT/PMT/PES/PTS; ADTS → raw AAC + ASC). It's
       tested against the real ffmpeg fixture `engines/__fixtures__/tiny.mpegts`, named
       `.mpegts` because `.ts` would be compiled as TypeScript.
     - The decoder is configured from the first keyframe's SPS (`annexb.ts:
       avcCodecString`). B-frames (media servers' HLS): compressed frames wait in decode
       order and are fed by DTS; frames come out and are drawn by PTS. `optimizeForLatency`
       only without B-frames.
     - **Decoding is gated:** received video waits *compressed* and is decoded only
       `DECODE_AHEAD_S` (0.5 s) ahead of the clock, with at most 24 decoded frames
       (~3 MB each at 1080p; car decoders have few output buffers). Uses
       `optimizeForLatency`. A backlog more than 1 s behind the clock jumps to the
       newest due keyframe, so a slow decoder can't build an unbounded queue.
     - **Clock = the sound being heard**: once the shared AudioContext runs, media time
       follows `heardTime()` (`getOutputTimestamp()`: the context time at the speakers,
       i.e. `currentTime` minus the output latency, which can be hundreds of ms through
       car audio and changes while playing). Following `currentTime` instead put the
       picture ahead of the sound by that latency. Before sound is unlocked it's the wall
       clock (re-anchored on switching). Sound starts `AUDIO_START_LEAD_S` after the
       anchor, so the first buffers are on time; frames are drawn `PRESENT_LEAD_S` early
       (they show on the next refresh). Measured offset: median 11–20 ms, ≤ 35 ms.
     - Audio waits compressed too, is decoded 1.5 s ahead and handed to WebAudio 0.5 s
       ahead; what WebAudio hasn't played yet is taken back on pause/re-anchor and
       rescheduled. Playback waits for 0.5 s of buffer (max 1.5 s) before starting, and
       audio goes through a per-stream GainNode, so destroy() silences it at once.
     - Far behind (picture > 1.5 s behind the clock with a decoder backlog): the decoder
       is reset and restarts at the newest keyframe.
   - **Stats for nerds** (`page.ts` + `diagnose.ts`; its own button on the control bar,
     remembered): a panel over the picture, updated twice a second.
     On top a graph (`net-graph.ts`, one canvas, history kept at one point a second
     even while the panel is closed): the buffer as a gauge (marks at 15/20 s, red under
     5 s) and two minutes of what arrived, the link measurements, the stream's need and
     the waits for data. The progress bar shows what's buffered ahead (`buffered`).
     Then one sentence on how playback is going or why it stutters (network: data
     arriving slower than real time with a low buffer; server: HLS segments slow to
     start; decoder: picture behind the clock), then engine/codec/size/fps, receive rate
     vs the stream's own bitrate, buffer, last HLS segment's server wait and load time,
     decoder latency/queue/late/skipped/resets, picture-vs-sound offset, output latency.
   - **Quality presets** (`stream.ports.Quality`, mirrored in `player/quality.ts`,
     remembered per browser in localStorage), per codec:

     | Codec | low | medium (default) | high | max |
     |---|---|---|---|---|
     | H.264 | 480p/800k | 720p/1500k | 1080p/3000k | 1080p/6000k |
     | MPEG-1 | 480p/1000k | 720p/2000k | 720p/3500k | 1080p/5000k |

     Output keeps the source frame rate, snapped to a legal MPEG-1 rate.
     **Capped to the screen:** the player sends its display box in device pixels
     (`maxw`/`maxh` on the stream WS). `output_size()` caps the preset height, and
     ffmpeg fits the box at the source aspect ratio, never upscaling (2.39:1 films are
     width-limited). The bitrate stays, so a capped stream gets more bits per pixel.
     The settings sheet tells the viewer the window's maximum, what's playing now, and
     each level's real output size: above the window size a higher level only adds
     bitrate.
5. Progress goes to Emby as the viewer (start / every 10 s / pause / stopped, and
   `sendBeacon` when leaving), so resume points and "watched" match other clients.

## Immich car host (prototype)

Opening a video in Immich's viewer opens our player, which plays Immich's own MP4/MOV playback
file: no transcoding, no BackseatFin server, no Immich API key (`docs/immich.md`).

- **Host** (`frontend/immich-host.conf.template`, nginx on `:8081`): not in the image, mounted
  under `/etc/nginx/templates/`. One setting, `IMMICH_URL` (Immich's internal origin, no
  trailing slash). The reverse proxy sends it only document requests, which get the
  `immich-inject.js` script tag (`sub_filter`), and `/_backseatfin/*` (`play.html`, assets);
  `/api` and the rest go straight to Immich on the same origin, so Immich checks every
  request with the browser's own session.
- **Which browsers:** off until `?backseatfin=on` (localStorage `backseatfin:immich-car`,
  `off` undoes it), or decided by the proxy for a whole hostname with the request header
  `X-BackseatFin-Immich-Car: on|off`, which wins. Share links are left alone.
- **Hand-off** (`src/immich/inject.ts`, built to the fixed name `immich-inject.js`): Immich's
  viewer autoplays, so its video's source is held (`setAttribute`/`src` patched, only when
  switched on): the element never gets it, and `/_backseatfin/play.html?immich=<asset>&t=`
  opens as a full-screen iframe layer; Back posts `backseatfin:close` and Immich's element
  stays without a source. Fallbacks: `loadstart`/`play` events, a tap on `media-play-button`.
  In scope: only the asset viewer's video (`slot="media"` in a `media-controller` with a
  `media-play-button`). Not motion photo clips (the poster is another asset's), memories,
  hover previews or share links. Like `inject.js` it must be one
  standalone file: it imports nothing, and nothing imports it (`check-inject.mjs`).
- **Player:** `sources/immich.ts` (loaded only for `/_backseatfin/` + `?immich=`) with its own
  engine through `PlaybackSource.engineFactory`: `engines/file-engine.ts` reads the file by
  range requests with mediabunny (MPL-2.0, in its own chunk; license in `public/vendor/`),
  ≤ 12 s ahead, into the shared WebCodecs pipeline (`pushVideo`/`pushAudio`,
  `startPosition`). Any codec the browser decodes, AAC-LC sound or none. The track's
  rotation (clockwise degrees) turns the drawing (`engines/rotation.ts`), and sizes are the
  displayed ones. `fixedQuality`: no
  quality levels or advice.
- No personal hosts in code: addresses only through `IMMICH_URL` and the user's own proxy.

## HDR and Dolby Vision

Untreated, HDR10 plays washed out and Dolby Vision profile 5 plays purple/green: P5 has
no HDR10 base layer and needs DV's reshaping metadata, which Debian's ffmpeg can't
apply.

- HDR streams (`StreamSpec.hdr`, from Emby's `VideoRange` ≠ `SDR`) use
  **jellyfin-ffmpeg** (`/usr/lib/jellyfin-ffmpeg`), whose tone mappers do the DV
  reshaping. Everything else, including yt-dlp, keeps Debian's ffmpeg.
- **GPU first** (Intel only so far): VAAPI decode, then `scale_vaapi`, then OpenCL
  `tonemap_opencl`. Needs `/dev/dri` plus the host's video/render groups
  (`docker-compose.intel.yml`).
- **CPU fallback**: `tonemapx`, capped at 720p, used when there's no GPU, when the GPU
  attempt produces nothing, and then for `GPU_COOLDOWN_S` (10 min). With no
  jellyfin-ffmpeg (e.g. a dev machine), HDR plays untouched.
- Subtitles are drawn after tone mapping. PGS is overlaid at the source resolution (the
  GPU path tone-maps full-size first; the CPU path overlays in 10-bit), so its canvas
  still lines up.
- Measured on an Intel N305, 4K source to H.264, multiples of real time:

  | Path | 720p | 1080p |
  |---|---|---|
  | GPU | 3.2–3.5× | 1.9–2.4× |
  | GPU, two streams at once | — | ~1.17× each |
  | CPU | 1.6× | 0.9–1.2× (too slow, hence the cap) |

- Intel's OpenCL runtime isn't in Debian trixie. It comes from Intel's GitHub releases
  (the versions Jellyfin's own image ships), checksum-pinned in the Dockerfile. To bump
  it, take the versions from a newer `jellyfin/jellyfin` image (`dpkg -l | grep intel`)
  together with the published sha256s.
- Kernels compile on first use (~4 s). `NEO_CACHE_DIR` on the data volume makes that a
  one-off.

## Auth & security

Credentials:
- **Setup code** (`auth/setup_codes.py`, table `SetupCode`, one row, SHA-256 only): 6
  digits, one use, burnt after 5 wrong tries. Issued at startup when no device is
  signed in (24 h, printed to the log: the one credential that is ever logged) and by
  `backseatfin-code` in the image (`app/scripts/setup_code.py`, 15 min; runs as
  PUID:PGID so the DB keeps its owner). Server and command share it through the DB.
  `POST /api/auth/login {key}` takes a setup code or the API key.
- `X-API-Key` header: scripts and curl. `API_KEY` is optional (empty = no key
  accepted). Browsers never store the key.
- `bsf_device` cookie (HttpOnly, Lax, Secure behind https, 400 days, SHA-256 in DB),
  minted by a code/key login, an invite or TV-style pairing (6-digit code + QR,
  approved from a signed-in phone; the car polls with a 128-bit pairing id and gets the
  cookie once). Every device belongs to a profile: code/key login → the owner's,
  pairing → the approver's, invite → the invite's. A browser signed in already that
  pairs again or redeems an invite switches: its old device is revoked.
- **Invites** (`auth/invites.py`, table `Invite`, SHA-256 only): owner-made, 8
  characters from 31 letters without 0/O/1/I/L (~40 bits), `XXXX-XXXX`, 7 days, one use,
  one live per profile. `POST /api/profiles/{id}/invites` returns it once with the link
  `https://<host>/join#XXXX-XXXX` (the fragment never reaches a server or a log);
  `POST /api/auth/invites/redeem {code, name}` (code in the body). Wrong, expired or
  used → 404; 10 failures within 10 min (all clients together, in memory) → 429 for
  everyone until the oldest is 10 min old.
- `bsf_player` cookie: the car player only, see the hand-off above. No profile.

Profiles (`auth/profiles.py`, `profile_routes.py`): `Principal.profile_id`/`is_owner`.
Owner-only (`require_owner`): `/api/profiles` (list, create ≤ 10 friends, rename,
remove = its devices, invite and library go; the owner's can't be removed → 409) and
its invites. Devices: the owner lists/revokes all (`profile_id` groups them), a friend
only their profile's (another's → 404).

Profiles in the app (`features/auth`, screens `admin-`, `member-`, `join-`,
`switch-profile-screen.tsx`):
- Settings starts with whose profile this is and **Switch profile** (`/switch` = the
  pairing screen; approved from another profile's phone, the browser moves there and
  the cache is dropped). The owner then sees **Members** (one line per profile → its
  page `/settings/members/<id>`: devices, Invite, Rename, Remove with a confirm); a
  friend only their own devices.
- **Invite**: the code is shown once, in a sheet (`components/ui/sheet.tsx`) with the
  link, Share link (`navigator.share`, else copy) and Copy; an open invite can be
  withdrawn or replaced.
- **`/join`** is outside the auth gate (it's how a friend's phone signs in).
  `main.tsx` calls `takeInviteFromUrl()` before anything renders or fetches: it keeps
  the code from `#XXXX-XXXX` and `history.replaceState`s the fragment away. 4 + 4 boxes
  over one real input ("Type it" for a typed code); a browser signed in already is
  warned that joining switches it; 404 and 429 have their own states; after joining,
  the next step (open the app in the car) and its approve field are right there.
- **Header**: `components/settings-button.tsx` (shared, reads the session query in
  `lib/session.ts`) is the gear, or on a **friend's** profile the profile's initial
  with a small gear; the owner's keeps the plain gear. Initials use the
  `--avatar-1..5` tokens (`components/profile-avatar.tsx`, by profile id).

**Stream slots** (`stream/slots.py`, `auth/deps.py: claimant_for`): at most
`MAX_CONCURRENT_STREAMS` in all; the owner's profile and the API key take any free
slot; a friend's profile and an Emby player session get one stream each and together
at most max − 1, so one is left for the owner. Nothing playing is stopped. A refused
request waits ≤ 5 s first (a seek's new socket arrives before the old one is noticed
gone), then closes 1013 "the server is busy, try again in a minute". Emby player
sessions count as a friend's unless their Emby user id is in `PRIORITY_EMBY_USERS`
(comma-separated; the owner's own Emby account), then as the owner's.

**fail2ban contract:** 401/403 only for a *presented* wrong credential (bad key,
revoked/unknown cookie, rejected Emby token, unauthenticated WS).
`GET /api/auth/session` is always 200; a wrong pairing code from a signed-in phone is
404; a wrong/expired/used invite is 404 (too many: 429); a valid friend device on an
owner-only route is 404 (a valid credential isn't a wrong one); Google's refusals are 409/503, Telegram not answering is 503 and YouTube's bot
check 503 (`youtube_blocked`); the frontend never retries 4xx. So users can ban on repeated 401/403 in their
reverse proxy's log (`docs/reverse-proxy.md`) without the car banning itself. Keep
all of this true.

Logs: the backend never logs tokens. ffmpeg gets the Emby token only via `-headers`.
A stream's address is signed, so ffmpeg's error text and a failed stream's traceback go through
`app/failure.py: hide_urls` (https://host/…), before being cut short.
The pairing id a car polls with (`GET /api/auth/pairings/<id>`) is a credential too:
uvicorn's access log (`_HidePairingIds` in `main.py`) and the web image's nginx access
log (`log_format redacted`) write it as `…`/`...`; the same two hide the whole query
of `/api/google/callback` (Google's code and state). httpx logs at WARNING only (at INFO
it logged every signed googlevideo URL). **Google tokens** (a profile's own Google
account, `docs/google.md`) are credentials like the rest: the refresh token encrypted at
rest (`TOKEN_KEY`), access tokens in memory only, both sent only in the
`Authorization` header or a POST body, never logged, put in a URL or returned to the
frontend.
**The Telegram bot's token** has to be in the path of Telegram's addresses (its API has no other
way), so `telegram/adapter.py` lets no address out: httpx's errors are replaced by our own
(`TelegramError`, with neither as context), and httpx logs at WARNING only. It never goes to the
frontend; a connect code only in the answer to `POST /api/telegram/connect`.
yt-dlp runs without YouTube cookies by design.

## Frontend rules

Structure: `components/ui/` (shadcn primitives + `QueryState`, `QrCode`,
`NativeSelect`) · `features/<name>/{api,components,hooks,lib,types}` (no cross-feature
imports) · `screens/` compose features · `lib/` shared (API client, `QueryClient`
factory with the global 401 → re-check-session hook, admin i18n) · `player/` the car
player (framework-free; nothing in it imports React). `src/inject/` is separate.
Nothing outside it may import from it, and it imports only `./parse`, so `inject.js`
bundles as one standalone file. Otherwise Rollup splits a shared chunk; `npm run build`
fails via `scripts/check-inject.mjs`. Shared constants are copied, with a test
asserting the copies match (`CLOSE_MESSAGE`). Hook files are `use-kebab-case.ts`.
Routing: `lib/router.ts` (pushState + `useLocation`, no router dependency) and a path
switch in `App.tsx`: `/` home, `/search`, `/v/<id>`, `/c/<id>`, `/p/<id>`, `/settings`,
`/settings/members/<id>`, `/switch`, `/pair`, and `/join` (outside the auth gate), then the
extensions' paths. In-app links are `components/ui/link.tsx` (a real `<a>`). The player is
its own page (`play.html`, `/play?yt=<id>&t=&back=`), so its back returns by history
when it came from `back` (page restored from the back/forward cache, which `main.tsx`
refetches) and by `location.replace` otherwise. `index.html` has `<base href="/">`:
assets are built with relative URLs (the player also serves under `/car/`), and deep
routes would otherwise resolve them under `/v/`. The app is always dark (car).
Client state: React state + the URL only (no store library).

Styling: colors only from tokens in `src/index.css` (the player's in
`player/page.css`). `npm run lint` enforces it (stylelint `color-no-hex` +
`scripts/check-tokens.mjs`). Car-facing screens use big touch targets (≥ 56 px in the
player's controls, 48 px in its settings sheet) and native `<select>` pickers.
Car-facing screens are designed and screenshotted at 804×638 CSS px @ DPR 1.96 (the
Tesla's measured browser window), plus 1306×816 for a full-width window: what matters
must fit the first screen at 804×638 without being cut off.

UI text: every user-visible string goes through i18n (`player/i18n.ts` for the
player; `lib/i18n.ts` + `useT()` from `components/i18n.tsx` for the admin site),
English first, then Chinese. A test checks the Chinese table has every key.

## Testing

- Backend `pytest`: services against fake ports (`TubeSourcePort`/`TubeWebPort`,
  `EmbyApiPort`, transcoder); dropping removed tables; ffmpeg argument
  building (headers, track maps, both subtitle kinds, unsafe paths, HDR paths, the
  viewer box); stream temp-file cleanup; auth/pairing/player-session API flows via
  TestClient. Mock the port, never the service.
- Profiles: the profiles-1 copy from a 1.0-schema DB (init twice → in the owner's
  profile once, devices owned, old tables untouched); every per-profile route isolated
  between two profiles; invites (one use, expiry, replaced, 404s, 429, switching revokes
  the old device); pairing into the approver's profile; every owner-only route 404 for
  a friend device; the slot policy.
- Frontend `vitest`: server-state hooks through MSW, auth gate flows, `QueryState`/
  `QrCode` renders, i18n, pure helpers (`inject/parse`, `player/params`, `player/net`,
  `player/quality`), the TS demuxer, and the `<car-video>` state machine with a fake
  engine (`player/car-video.test.ts`: seek coalescing, stall resume, end, fallback,
  start timeout, outage retry, stale callbacks).
- Tube: strings complete in all languages, formatting, hooks through MSW (home,
  follow → refetch, search gating, YouTube's error reason), `VideoCard`, the router,
  `readTubeParams` (no open redirect). Backend: link parsing, the image-host allowlist
  (no SSRF), format choice, the TTL cache, the resolver (pass-through spec, dead URL →
  re-extract, live from the edge, bad id refused), captions (track choice, json3), the library (follow → feed, RSS failure → channel
  list fallback, resume threshold), followed playlists (newest first, removed items go,
  only stale ones re-read), recommendations (turns, exclusions), home with something
  to continue (regression: 500), ffmpeg pass-through args.
- End to end against real YouTube (Playwright, `--use-angle=gl-egl` on the iGPU; not in
  CI): sign in → search → video → channel → follow → play (frames, sound clock) → seek →
  back → resume offered → home rows → pasted link.
- Media server source (`sources/mediaserver.test.ts`): credentials, device id, the HLS
  query, one transcode per choice and stopping the old one, progress reports.
- Plugin (`jellyfin-plugin/…Tests`, xunit): which hosts get which script tag, the web
  index match, idempotent injection.
- End to end against a real Jellyfin (Playwright; not in CI yet): Play → layer → frames
  → seek, quality, audio, subtitles, pause/resume → Back → resume point saved, no
  transcode left running.
- Telegram (`tests/test_telegram.py`): a fake port behind the app and a mock transport under the
  adapter, never a real call: codes (once, expired, wrong, another profile's), one chat per
  profile, a removed profile, what is sent and every refusal, the limit, the loop's offset,
  back-off and stop, and the token in no log line at DEBUG.
- A bug fix comes with a regression test.

## Forbidden

- Business logic in `routes.py`; a service importing yt_dlp/httpx/subprocess directly.
- Hand-written FE types for API shapes; the frontend calling Emby's API directly.
- Raw hex / Tailwind palette colors outside the token files.
- Hard-coded UI strings outside the i18n tables.
- Reading the microphone in any way: `car-mic.ts` opens it and stops its tracks, nothing
  else (no element, AudioContext, MediaRecorder, WebRTC, processing or network).
- A long blocking call (yt-dlp) on the event loop: `asyncio.to_thread`. And a sync
  route (run in a thread) must not start event-loop tasks: make it `async`.
- YouTube cookies anywhere in this repo or its env. (The Google account of
  "Google playlists" is OAuth for the Data API, never cookies, and never used for
  playback or by yt-dlp.)
- Any credential (API key, device/player cookie, Emby token, Google token; the Telegram bot's
  token but for `telegram/adapter.py`) in a URL, browser storage
  beyond the tab-scoped hand-off, or a log line (the one exception: the first start's
  one-time setup code).
- A 401/403 for "not signed in yet" (see the fail2ban contract), or for anything Google
  refused (409/503 with a reason instead) or YouTube's bot check (503 `youtube_blocked`).
- Gating car-only behaviour on the User-Agent (the car's UA has no "Tesla" token).
- Imports in `src/inject/` beyond `./parse`, or any in `src/immich/inject.ts` (each must build
  to one standalone file).
- The Jellyfin plugin acting in a browser nobody chose (car hostname or car mode).
- Unbounded ffmpeg: every stream goes through `StreamService`'s slot cap.
- Personal hostnames, addresses, paths or IDs in code, docs or tests: use
  `example.com` names and `.env` settings.
