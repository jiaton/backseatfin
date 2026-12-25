# Design: Google sign-in per profile, to tidy the profile's own YouTube playlists

Status: approved by the owner (2026-12-01); the decisions below replace the open points.
Backend built (this branch); the frontend follows against `frontend/openapi.json`.
The setup guide for self-hosters is `docs/google.md`.

## What changes for people

- Settings → **Google account**: "Connect Google" (on the phone, signed in to this
  profile) → Google's consent page → back in Settings: "Connected as <channel name>",
  with Disconnect. Each profile connects its own account; the owner can also disconnect
  a friend's in Members (its confirm says the friend will have to connect again). The app
  can't tell the car from a phone (no User-Agent gating), so "Connect Google" is shown
  everywhere; on wide screens (by viewport) it adds a QR "or scan with your phone, signed in
  as <profile>" (typing a Google password in the car is no good).
- Settings → Following → each followed playlist the connected account **owns** gets a
  switch **"Remove videos after watching"** (off by default). With Google connected, a
  playlist owned by someone else shows "Owned by <channel>: can't be changed" and no
  switch; not connected, Following shows one line instead: "Connect Google to remove
  watched videos from your own playlists".
- A video watched to the end (the existing "finished" rule: within 30 s of the end,
  or the last 10% of a video under 5 min) is
  removed from those of the profile's own followed playlists that have the switch on.
- A **"Remove from playlist"** button where a video is played from one of the profile's
  own playlists (placement: mockups A/B/C).
- Nothing about playback changes. Without the Google settings in `.env`, none of this
  shows.

## Two separate ways to YouTube (made explicit)

| | Playback, browsing (unchanged) | Playlist editing (new) |
|---|---|---|
| How | yt-dlp + RSS + image hosts, anonymous | YouTube Data API v3, official, OAuth 2.0 |
| Identity | none, no cookies, no Google account | the profile's own Google account, by its choice |
| Code | `tube/adapter.py`, `tube/web_adapter.py` | new `tube/google_adapter.py` only |

The OAuth token is never given to yt-dlp, and the stream path never sees it. The
"no YouTube cookies" rule stands: an OAuth refresh token is an API credential the user
granted, not a browser cookie, and it only calls `googleapis.com`.

## Google side (each self-hoster brings their own client)

Nothing Google-specific is in the repo. `.env`:

- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI` = `https://<admin host>/api/google/callback`
- `TOKEN_KEY` (once `GOOGLE_TOKEN_KEY`, still read) = the key that encrypts the stored tokens (`backseatfin-keygen` prints
  one)

All four set → the feature is on; otherwise it is hidden (`/api/google/status` says
`available: false`).

`docs/google.md` walks through it: a Cloud project → enable "YouTube Data API v3" →
OAuth consent screen (External, the app's name, the scope below, your own address as a
test user) → Credentials → OAuth client "Web application" with the redirect URI →
copy ID and secret to `.env`.

**Publish the consent screen ("In production")**: in "Testing", Google expires refresh
tokens after 7 days, so the car would ask for reconnection weekly. Unverified and in
production, the app works for up to 100 users, and each sees a "Google hasn't verified
this app" step once (Advanced → continue). That is fine for a household.

Scope: `https://www.googleapis.com/auth/youtube.force-ssl` only: the narrowest one that
can delete playlist items (`youtube.readonly` can't). Google calls it "sensitive", hence
the warning above.

**Quota**: the default is 10,000 units a day per Cloud project, shared by every profile.
Deleting an item costs 50 units and a list call costs 1, so about 190 removals a day.
That's plenty, and the doc says so.

## Flow and security

- `POST /api/google/connect` (signed in) → `{url}`. The state is 128 random bits kept in
  memory for 10 min and bound to the profile, plus PKCE (S256). The frontend goes to
  `url`.
- `GET /api/google/callback?code&state` (no auth needed: the state is the credential).
  The code is exchanged, the account's channel is read (`channels.list mine=true`), and
  the row is stored. The callback redirects to `/settings?google=connected|failed|denied`.
  - A bad, expired or used state is a redirect with `failed`, **never 401/403**: a fresh
    visitor or a stale tab can't get anyone banned.
  - `code` and `state` are redacted in uvicorn's and the web image's nginx access logs,
    like the pairing id.
- Stored: `GoogleAccount` (new table; key `profile_id`) holds:
  - `channel_id` and `channel_title` (+ `title_read_at`: `FeedRefreshLoop` re-reads the
    name after 25 days; one it couldn't re-read for 29 is dropped, `google_titles.py`)
  - `refresh_token_enc` (AES-GCM, key `TOKEN_KEY`, from `cryptography`, a new
    dependency)
  - `scopes`, `connected_at`
  - `needs_reconnect`, `last_error`

  Access tokens are kept in memory only, refreshed when they have less than 60 s left.
  Never logged, never in a URL (the `Authorization` header only), never sent to the
  frontend.
- `invalid_grant` (revoked, password changed) → `needs_reconnect = true`. The UI shows
  "Reconnect Google" and nothing is retried until the profile reconnects. Our API
  answers that state with 409 and `reason: reconnect`, never 401/403.
- Disconnect: revoke at Google (`oauth2.googleapis.com/revoke`), then delete the row and the profile's
  `PlaylistRemoval`s (others are deleted after 29 days, by `FeedRefreshLoop`).
  Removing a profile does the same.
- Who can do what:
  - A profile connects and disconnects its own account.
  - The owner (`require_owner`) sees every profile's state in Members and can disconnect
    one.
  - Nobody can use another profile's token.

## Ownership

`playlists.list(id, part=snippet)` → `snippet.channelId` must equal the connected
`channel_id`. It is cached per (profile, playlist) for 30 min, and re-checked on connect
and when the switch is turned on.

- Not owned → `owned: false` in `/api/tube/following`: no switch, no button, no
  auto-remove.
- A 403 from Google anyway (ownership changed) → `owned: false`, the switch is turned
  off, and Settings says why.
- YouTube's own "Watch later" and "Liked" can't be edited through the API (Google
  blocks it). Only real playlists can.

## Remove after watching

- `PlaylistFollow` gets `remove_after_play` (BOOLEAN, default 0) via `_ensure_column`.
  Per playlist, per profile.
  - **Decided:** per playlist (not one global switch).
- Trigger: in `record_progress`, the moment a row turns `finished` (false → true). The
  service queues a removal for each of that profile's followed, owned playlists with the
  switch on whose local items (`PlaylistItem`) contain the video.
  - **Decided:** wherever it was played ("watched it" means done), so the player
    sends nothing new. A non-owned playlist has no switch (`owned: false`).
- `PlaylistRemoval` (new table: profile_id, playlist_id, video_id, auto,
  playlist_item_id, position, state, tries, last_error, next_try_at, created_at, plus the
  local row's title/channel/duration/seen_at; `position` kept for Undo) is a small queue, so a removal survives restarts and quota days.
  - It runs at once in a task; failures are retried by `FeedRefreshLoop`, giving up
    after 5 tries.
  - `playlistItems.list(playlistId, mine)` finds the item id(s), then
    `playlistItems.delete(id)` for each.
  - Quota exceeded → kept for the next day.
- Local effect at once: the item's `PlaylistItem` row is removed, so home's shelf
  updates without waiting for the next read. The playlist is the user's on YouTube, so
  every profile following it sees the change anyway.

- An automatic removal can be undone too: the player's "Up next" says "✓ Removed from
  <playlist> (watched)" with Undo (re-inserted at its old position).
  - **Decided (signal):** `GET /api/tube/videos/{id}/removals`: the video's removals
    from the profile's playlists in the last 6 hours (not undone), each with its id,
    playlist, `auto`, `state`. The player asks once at the end, after its last progress
    report; Undo is `POST /api/tube/removals/{id}/undo`. Nothing added to `/next`.

## Manual "Remove from playlist"

`DELETE /api/tube/playlists/{id}/items/{video_id}`, same path as above, done
synchronously. Errors:

| Case | Answer |
|---|---|
| Not owned | 409 `not_owned` |
| Reconnect needed | 409 `reconnect` |
| Quota exceeded | 503 `quota` |
| Not connected | 409 `not_connected` |
| Google unreachable | 503 `unavailable` |

The body is `{detail: {reason, message}}` (`GoogleErrorOut`). It answers the removal
(`TubeRemovalOut`, with the `id` Undo takes); on an error nothing changed (the local row
stays, no queue entry).

Shown only where the list is an owned playlist (`list=playlist:<id>` or
`shelf:<id>`): `GET /videos/{id}?list=` returns `list_owned` so the page knows (and
`list_remove_after_play`, so Up next can leave out "Remove from" when the switch will
do it).
Proposed placement (mockups): **A** a button on the video page next to Watch later, plus
**B** "Remove from <playlist> & play next" in the player's Up next (not when the switch
already removed it). Not C on home's shelves: a permanent delete next to Continue's ×
(hide) is a mis-tap risk while driving; at most on the playlist screen. B alone misses the
list's last video (no Up next), so B always comes with A. Removing is permanent on YouTube, so the button asks once ("Remove? It's
gone from the playlist on YouTube too"), with an Undo toast for 5 s (Undo re-inserts it
at the same position, `playlistItems.insert`, 50 units).

## Code layout

- `tube/google_ports.py: YouTubeAccountPort` covers authorize URL, exchange, refresh,
  my channel, playlist owner, list items, delete item, insert item, revoke.
- `tube/google_adapter.py` (httpx) is the only file calling Google.
- `tube/google_service.py` handles connecting, tokens and the ownership cache;
  `tube/google_removals.py` the removal queue, removing by hand and Undo;
  `core/secrets.py` AES-GCM for the stored refresh token;
  `tube/google_schemas.py` the account's API shapes.
- `tube/google_routes.py`, `tube/models.py` (tables).
- `container.py` wires it only when configured. `openapi.json` and `schema.d.ts` are
  regenerated.
- Frontend:
  - `features/google/` (hooks, `GoogleCard`)
  - the switch in `FollowingCard`
  - the button on the video page and/or the cards (mockup pick)
  - strings in all languages

## API (as built)

Every route answers 404 without the four settings, except `status` (`available: false`)
and a video's `removals` (`[]`). Google's refusals are 409/503 with
`{detail: {reason, message}}`, never 401/403.

| Route | Who | Answer |
|---|---|---|
| `GET /api/google/status` | signed in | `{available, connected, channel_title, needs_reconnect, connected_at}` |
| `POST /api/google/connect` | signed in | `{url}`: go there (top-level) |
| `GET /api/google/callback?code&state` | anyone | 302 `/settings?google=connected\|failed\|denied` |
| `POST /api/google/disconnect` | signed in | 204 (revoked at Google) |
| `GET /api/google/accounts` | owner | `[{profile_id, …status}]`, every profile |
| `DELETE /api/profiles/{id}/google` | owner | 204 (404 unknown profile) |
| `GET /api/tube/following` | signed in | playlists gain `owned`, `remove_after_play` |
| `PUT /api/tube/playlists/{id}/remove-after-play {enabled}` | signed in | the playlist (`TubeFollowedPlaylistOut`); 404 not followed; 409 `not_owned`/`not_connected`/`reconnect` |
| `DELETE /api/tube/playlists/{id}/items/{video_id}` | signed in | `TubeRemovalOut`; 409 `not_owned`/`not_connected`/`reconnect`, 503 `quota`/`unavailable` |
| `POST /api/tube/removals/{id}/undo` | signed in | `TubeRemovalOut` (`state: undone`); 404 not the profile's |
| `POST /api/tube/playlists/{id}/items/remove {video_ids}` | signed in | `TubeBatchOut`, a result per video; 422 none, over 50 or repeated; 409/503 as above when nothing was removed |
| `GET /api/tube/playlists/{id}/batch` | signed in | `{action, done, total}` of the batch running, or `null` |
| `POST /api/tube/removals/batches/{batch_id}/undo` | signed in | `TubeBatchOut`; 404 not the profile's; 409/503 when nothing came back |
| `GET /api/tube/playlists/{id}` | signed in | gains `owned`, `finished` |
| `GET /api/tube/videos/{id}/removals` | signed in | `TubeRemovalOut[]`, last 6 h, newest first |
| `GET /api/tube/videos/{id}?list=` | signed in | gains `list_owned`, `list_remove_after_play` |

`TubeRemovalOut = {id, playlist_id, playlist_title, video_id, auto, state:
pending|done|failed|undone, last_error, created_at}`.

## Tests

- Backend, against a fake `YouTubeAccountPort`:
  - connect → callback stores an encrypted token (the DB column is not the token)
  - a bad, expired or reused state → redirect, no 401/403
  - refresh on expiry; `invalid_grant` → `needs_reconnect` and 409
  - ownership: owned vs other's; a 403 turns the switch off
  - finishing a video queues and performs removals only for owned, switched-on
    playlists that hold it; not finishing does nothing
  - retries and quota
  - manual delete and undo
  - disconnect revokes; profile removal revokes
  - caplog contains no token, code or state
  - access log redaction
  - routes stay `require_auth`, owner routes 404 for friends
- Frontend (MSW):
  - connect button → redirect URL
  - status states: available off, connected, reconnect
  - the switch shown only for owned playlists
  - the remove button: confirm, undo, 409 messages
  - strings complete

## Out of scope (later, if wanted)

Adding to playlists from the car, liking, subscriptions sync. (Reading private
playlists: built since, `docs/design-own-playlists.md`.)
