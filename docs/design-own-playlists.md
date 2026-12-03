# Design: follow your own playlists (private too) through Google; remove local "Watch later"

Status: approved by the owner (2026-12-03), layout merged 1A. The backend is built; what
differs from the first draft is written into the sections below, and the API is in "API
(as built)". The frontend follows against `frontend/openapi.json`. Builds on Google
sign-in (`docs/google.md`, `docs/design-google.md`).

## What changes for people

- Settings → Following gets a **"Your playlists"** section when the profile has Google
  connected. It lists the account's own playlists (public, unlisted and **private**, with a
  badge), each with Follow / Following. One tap follows; no link needed.
- Not connected (but Google is set up on this server): one line, "Connect Google to pick
  from your own playlists, including private ones". Google not set up: nothing new.
- The paste-a-link field stays, for other people's public and unlisted playlists (and
  channels).
- A followed private playlist works like any other: a home shelf, Up next, "Remove after
  watching", the manual remove.
- **Local "Watch later" goes away**: the button on the video page, the home shelf, Up next
  through it, its API and its data (owner OK'd deleting the saved items).
- **YouTube's own Watch later and History can't be mirrored.** Google removed them from the
  Data API in 2016 (they come back empty). A private playlist is the way to "save for the
  car" now.

## A. Your own playlists

### Listing (the picker)

`GET /api/google/playlists` (see "API (as built)"): followed ones first, then YouTube's
order.

- From `playlists.list?mine=true&part=snippet,status,contentDetails&maxResults=50`, paged:
  1 unit per 50 playlists.
- Cached 5 min per profile. `following` and `remove_after_play` come from `PlaylistFollow`,
  not the cache.
- Not connected → 409 `not_connected`; needs reconnect → 409 `reconnect` (as built, never
  401/403).

### Following one

The existing `PUT /api/tube/playlists/{id}/follow` decides how the playlist will be read:

- The caller's Google account owns it and it is **private** → read through the API (below).
- Otherwise → the anonymous path as today (yt-dlp), public and unlisted only.

`Playlist` gets:
- `read_via` (`anonymous` | `google`, a string column via `_ensure_column`, default
  `anonymous`, so a third way can be added later; `ReadVia`)
- `reader_profile_id`: the profile whose account reads it
- `last_read_at`: the last read that worked (`last_checked_at` is the last try)

Owned public and unlisted playlists stay on the anonymous path. It works today and costs no
quota. Reading every owned playlist through the API would cost ~2 units per 50 items on
every read: home re-reads a playlist after 60 s, and the loop every 30 min.

Privacy changes are followed both ways, from the account's own list. It's cached 5 min, but
following, and switching a playlist to `google`, always read it fresh: other followers lose
their follow by that.
- **Made private**: the anonymous read fails, a connected follower's account has the
  playlist as private → `google`. Only then: YouTube failing on a public playlist switches
  nothing. Other followers without that account stop following it (it isn't theirs to see
  any more, as on YouTube).
- **Made public or unlisted**: the next read that works anonymously → `anonymous`. It's tried
  when the account's list says so, and when no account can read the playlist (disconnected,
  reconnect needed, not in the account).

A private playlist is visible to its reader and to profiles connected to the same account.
When the reader disconnects, such another profile goes on reading it.

### Reading a private playlist (OAuth)

`tube/google_adapter.py` (the only file calling Google; never yt-dlp) gets two calls:

- `playlistItems.list?playlistId&part=snippet,contentDetails,status&maxResults=50`, paged,
  1 unit per page. `snippet.publishedAt` is **when it was added to the playlist**, a real
  "seen" time, better than today's guess on the first read.
- `videos.list?id=…(50)&part=contentDetails` for durations, 1 unit per 50.

The service maps both onto the same `PlaylistItem` rows as the anonymous path. Shelves, Up
next, removals and the home feed need no change; the playlist's own page shows the stored
rows, oldest added first. Items the API marks private or deleted are dropped, as
`adapter.py: _is_video` does today, and so are those `videos.list` doesn't have.

**Known limit:** a private playlist shows its first 200 videos (`ITEM_LIMIT`); the public path
shows the first 60 (`LIST_LIMIT`). YouTube lists the oldest added first, so in a longer playlist
the newest additions don't show.

`playlists.refresh_playlist` picks the reader from `read_via`. The anonymous one is the
existing `TubeService.playlist(fresh=True)`; the Google one is a new
`GooglePlaylists.read(session, profile_id, playlist_id)` (`google_playlists.py`). Both go through ports, never httpx in
the service. Same 60 s home freshness and loop.

**Quota**: 10,000 units a day per Cloud project, shared. A 100-item private playlist costs
~4 units per read, so ~1,200 a day if home is opened 300 times. The loop adds ~200. That
leaves plenty for removals (50 each). `docs/google.md` gets one line on this.

### Playback

Unchanged: videos still play anonymously through yt-dlp. A video in a private playlist is
usually public or unlisted, so it plays. A private video can't, so it isn't listed. The
token is never given to yt-dlp.

### Google disconnected, or reconnect needed

The shelf and the followed playlist say what the profile has to do, `needs_google`:

| Value | When |
|---|---|
| `connect` | no Google account connected |
| `reconnect` | Google refused the stored sign-in, or it can't be opened (the key changed) |
| `not_in_account` | the connected account doesn't have the playlist: another account's, or deleted on YouTube |

- A shelf with `needs_google` set stays in home's answer even with no videos.
- No 401/403 anywhere. Quota used up or Google unreachable: what's there stays, and the next
  refresh tries again.
- **Disconnecting** (or connecting another account, or removing the profile) deletes the
  items and the **title** of the playlists read with that account, at once. The follow stays;
  `title` is null in the API (the app shows "Private playlist") until the next read that works.
- **Reads that keep failing**: items and title go 29 days after the last read that worked
  (`DROP_AFTER_DAYS`; YouTube API Services allow 30), by the refresh loop.
- Reconnecting reads them again when home next opens.
- A friend can't follow someone else's private playlist (it isn't in their picker, and an
  anonymous read of its link fails as today).

## B. Remove local "Watch later"

Removed:

- Frontend:
  - `later-button.tsx` and its use on the video page;
  - the home "Watch later" shelf;
  - `use-library` later hooks;
  - the strings in all languages.
- API: `/api/tube/later*`.
- Backend:
  - the later functions in `history.py`;
  - the later shelf in home's view;
  - `list=later` in `/next`;
  - "saved" in the recommendation exclusions;
  - references in `stream/routes.py` and `library.py`.

Old links with `list=later` (history, bookmarks) get `/next` → null, so there is no Up next
and no error.

Data, in two steps like the profiles migration:

1. This release: `ProfileLater` is no longer read or written. Its model moves to a legacy
   module used by nothing but `delete_profile_rows`. A rollback to the previous release
   still finds its table.
2. **Pending, next release:** add `profilelater` to `REMOVED_TABLES` and delete
   `tube/legacy.py`.

## Code layout

- `tube/google_ports.py` gains `list_my_playlists`, `list_playlist_items` and
  `video_durations`. `tube/google_adapter.py` implements them.
- `tube/google_playlists.py: GooglePlaylists` lists the account's playlists and reads a
  private one; `tube/google_reads.py` is the database side: who may see one, `needs_google`,
  what goes when.
- `tube/google_routes.py` gains the `GET /api/google/playlists` route.
- `tube/models.py` gains `Playlist.read_via`, `reader_profile_id` and `last_read_at`; `tube/legacy.py`
  keeps `ProfileLater`'s table.
- `tube/playlists.py` picks the reader.
- `openapi.json` and `schema.d.ts` are regenerated.
- Frontend:
  - `features/google/` gets a `YourPlaylists` component inside `FollowingCard`, with a
    private badge and a Follow button;
  - the shelf line for `needs_google`;
  - the Watch later removal.

## API (as built)

| Route | Answer |
|---|---|
| `GET /api/google/playlists` | `[{playlist_id, title, privacy: public\|unlisted\|private, item_count, thumbnail_url, following, remove_after_play}]`; 409 `not_connected`/`reconnect`, 503 `quota`/`unavailable`, 404 without Google set up |
| `PUT /api/tube/playlists/{id}/follow` | as before (`{id, title, …}`), now also the caller's own private ones; 404 when YouTube doesn't show it, 503 `quota`/`unavailable` when Google couldn't say whether it's the caller's own |
| `GET /api/tube/home` | `playlists[]` gain `needs_google: connect\|reconnect\|not_in_account\|null` and `is_private` (its badge); `later` is gone |
| `GET /api/tube/following` | `playlists[]` gain `needs_google` |
| `GET /api/tube/playlists/{id}` | also the profile's followed private ones |
| `GET /api/tube/videos/{id}` | `later` is gone |
| `GET /api/tube/next?list=later` | `null` (old links) |
| `PUT`, `DELETE /api/tube/later/{id}` | gone (404) |
| `POST /api/auth/login` | `name` optional: none sent = `""` stored, the app words it |

A playlist card's `title` can be `null` (see "Google disconnected").

## Tests

- Backend, against fake ports (`tests/test_google_playlists.py`, `test_tube_api.py`,
  `test_db_migrations.py`): the picker, choosing the reader, reading, both privacy switches,
  disconnecting, another account, the 29 days, quota, the adapter's mapping, Watch later gone.
- Frontend (MSW):
  - picker connected / not connected / unavailable;
  - follow from the picker;
  - private badge;
  - the reconnect hint;
  - no Watch later button or shelf;
  - strings complete.

## Owner's decisions (2026-12-03)

1. Picker **and** paste link: the picker lists the account's own playlists (public, unlisted,
   private with a badge) with a Follow / Following tap; the link stays for others' playlists.
2. Deleting the saved local "Watch later" items: OK.

## After the mockups (2026-12-03)

Layout (owner to pick; recommended **merged 1A**): "Your playlists" lives inside the
Following card, above the paste field, and each own playlist appears **once**: Follow /
Following plus, when followed, its "Remove videos after watching" switch. Others' followed
playlists and channels follow below as today. Order: followed first, then YouTube's order;
5 shown + "Show all N".

Settled while drawing:
- **Private (and deleted) videos inside a playlist are dropped**, like unavailable entries
  today (`_is_video`). No "can't be played" card: nothing to tap that can't play, and Up
  next / "Play all" need no skip logic. The "Private video" card in 3-home is not built.
- **A Google-read shelf with no videos stays on home while it needs Google**, showing its
  line, so the hint doesn't vanish with the items. An empty playlist otherwise stays hidden
  as today (it's listed in Following).
- Wording by state: needs reconnect → "Reconnect Google to update this playlist";
  disconnected → "Connect Google to update this playlist".
- **Disconnect deletes the items of that profile's Google-read playlists at once** (the
  follow stays; its title goes too), matching what privacy.html promises for Google data. The 30-day limit
  covers the "needs reconnect" case (connected, but reads failing).
- Not connected: one line replaces today's hint: "Connect Google to pick your own
  playlists, private ones too, and remove watched videos from them".
- Texts that change: `privatePlaylist` (paste field: private ones are followed from "Your
  playlists"), `googleWhat` (also reads your playlists), privacy.html EN + zh (no Watch
  later; reads your own playlists including private ones; disconnect deletes them).
- Chinese privacy names follow YouTube's own: 公开 / 不公开列出 / 私享; the app's existing
  "不公开" for unlisted becomes "不公开列出".

## Folded into the backend PR (PM, 2026-12-03)

- The default device name "浏览器" (`auth/schemas.py`) is a hard-coded UI string. The server
  stores no name (empty) when a login sends none, and the frontend shows a localized
  "Browser" for an empty name (all languages). Existing rows named "浏览器" are shown as
  they are (they may be a name someone chose). Test: a login without a name → empty name in
  the API; the devices list shows the localized fallback.
- `.env.example`: `FEED_REFRESH_INTERVAL_SECONDS` should stay under a day (the 29-day
  Google data margin and feed freshness depend on it).
- Release: one release with PR #21 (title refresh) and this feature; no 1.4.2 on its own.
