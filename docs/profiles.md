# Profiles

The owner's YouTube library is the owner's profile. Up to 10 friend profiles sit next
to it, each with its own history and resume points, followed channels, followed
playlists, searches and recommendations. Emby and Jellyfin are unchanged:
friends use their own Emby/Jellyfin accounts there.

This page describes what is built: the backend, and in the app the Members screens,
the `/join` page, the profile badge and Switch profile (AGENTS.md, "Profiles in the
app"). "Send to car" (the end) is built, backend and frontend.

## For people

- **Owner** (Settings → Members): add a profile (a name), invite (a link plus a short
  code, shown once, shared or copied), see each profile's devices, revoke a device,
  rename or remove a profile.
- **Friend**: opens the invite on the phone; that phone is now signed in to the friend's
  profile. A car is paired as before (QR + 6 digits) and approved from that phone, so
  it joins the approver's profile. A car signed in already that is paired again moves
  to the new approver's profile (its old device is signed out): Settings → Switch
  profile shows the pairing screen.
- A friend's car shows the profile's initial (with a small gear) where the settings
  gear is; the owner's keeps the plain gear.
- `GET /api/auth/session` says whose profile this is (`profile_id`, `profile_name`,
  `is_owner`).

## Data model

New tables (SQLModel, SQLite):

| table | key | columns |
|---|---|---|
| `Profile` | id | name, is_owner (exactly one), created_at |
| `Invite` | id | profile_id, code_hash (SHA-256), expires_at, used_at, created_at |
| `DataMigration` | name | done_at (marks one-off copies as done) |

`Device.profile_id` (added by `_ensure_column`; NULL, from before profiles, reads as the
owner's and was filled in by the copy below).

Per profile (`tube/models.py`), new tables because the old ones are keyed by video,
channel or playlist id alone:

| table | key | from the old |
|---|---|---|
| `ProfileWatched` | (profile_id, video_id) | `watchedvideo` |
| `ProfileLater` | (profile_id, video_id) | `latervideo` (Watch later, removed in 1.5.0; the table is dropped since 1.5.1, `REMOVED_TABLES`) |
| `ChannelFollow` | (profile_id, channel_id) | `followedchannel` (who follows) |
| `PlaylistFollow` | (profile_id, playlist_id) | `followedplaylist` (who follows) |
| `ProfileSearch` | (profile_id, query) | `searchquery` |

Shared, read once whoever follows: `Channel` and `Playlist` (name/title, avatar,
`last_checked_at`, `last_error`), and as before `FeedVideo` and `PlaylistItem`. A
profile's feed is `FeedVideo` joined with its `ChannelFollow`; its playlist rows are the
`PlaylistItem`s of the playlists it follows. The refresh loop reads every channel and
playlist that at least one profile follows, each once. When nobody follows one any more
(unfollowed, or its last follower's profile removed), its shared rows go.

### The one-off copy ("profiles-1")

`init_db`: `create_all`, then `_ensure_column("device", "profile_id")`, then
`core/migrations.py: run`:

1. Not done yet: create the owner's profile ("Owner", renameable) if missing, copy every
   old row into it (followed channels → `Channel` + `ChannelFollow`, playlists →
   `Playlist` + `PlaylistFollow`, history, watch later (since removed), searches), give devices with no
   profile to the owner, and add `DataMigration("profiles-1")`, all in one transaction.
   A row already there is never copied again.
2. Done already: only make sure an owner profile exists.

It ran in 1.1.0 (tested then with a 1.0-schema database and with one made by 1.0's own
code; verified on prod after the deploy). The release after removed the copy and its
legacy models and drops the five old tables (`core/db.py: REMOVED_TABLES`); the
`DataMigration("profiles-1")` row stays as a record. The run-once mechanism stays for
future copies (`core/migrations.py: COPIES`); each logs what it copied.

**Upgrading from 1.0.x: go through 1.1.x first** (start it once, then upgrade). A 1.0.x
database started on a later version directly refuses to start, with that message, and
nothing in it is changed (`core/db.py: _check_upgrade_path`: a legacy table with rows
and no `profiles-1` record).

## Auth

- `Principal` has `profile_id` and `is_owner`. The API key → the owner's profile. A
  device → its profile (a device whose profile is gone counts as unknown → 401). An Emby
  player session → no profile (it only plays, as before).
- Every `/api/tube/*` route takes the profile from the principal (`current_profile`);
  the services take `profile_id` explicitly.
- Setup-code and API-key logins → the owner's profile. Pairing → the approver's.
- **Owner-only** (`require_owner`): everything under `/api/profiles`. A valid friend
  device gets **404** there, not 403: 401/403 are only for a presented *wrong*
  credential (the fail2ban contract), and a friend's car or phone (or a shared mobile
  IP) must never be banned for it. The friend's UI never offers these actions anyway.
- Devices: the owner lists and revokes every profile's (`DeviceOut.profile_id` groups
  them); a friend only their own (another profile's device → 404).
- Recommendations are cached per profile and invalidated per profile.

### API

| route | who | what |
|---|---|---|
| `GET /api/profiles` | owner | profiles, the owner's first; `invite_expires_at` when one is open |
| `POST /api/profiles {name}` | owner | 201; more than 10 friends → 409 |
| `PATCH /api/profiles/{id} {name}` | owner | rename |
| `DELETE /api/profiles/{id}` | owner | its devices (signed out), invite and library go; the owner's → 409 |
| `POST /api/profiles/{id}/invites` | owner | 201 `{code, url, expires_at}`, the code shown once |
| `DELETE /api/profiles/{id}/invites` | owner | withdraw the open invite |
| `POST /api/auth/invites/redeem {code, name}` | anyone | device cookie for the invite's profile, `SessionOut` |

### Invites

- 8 characters from a 31-letter alphabet without 0/O/1/I/L (~40 bits), shown as
  `XXXX-XXXX`; case, dashes and spaces don't matter when typed. 7 days, one use, one
  open invite per profile (a new one replaces it). Only the SHA-256 is stored.
- The link is `https://<host>/join#XXXX-XXXX` (host and scheme from the request, as the
  proxy forwards them). The fragment never reaches a server, a proxy log or a Referer;
  `/join` reads it, clears it from the address bar and POSTs it. The page also takes a
  typed code ("open <host>/join, enter XXXX-XXXX").
- Wrong, expired or used → **404**, like a mistyped pairing code. Guessing: 10 failed
  redeems within 10 minutes (all clients together, in memory) → **429** for everyone,
  right codes included, until the oldest failure is 10 minutes old. 40 bits at 10 tries
  per 10 minutes is out of reach.
- Accepted trade-off: a stranger sending wrong codes can block every invite for up to
  10 minutes. Fine for a household; a restart clears it.
- A browser signed in already that redeems an invite switches to that profile: its old
  device is revoked.

## Stream slots

`MAX_CONCURRENT_STREAMS` (default 2) is still the total, shared by YouTube plays and the
server's Emby transcodes. Who gets one (`stream/slots.py`):

- The owner's profile and the API key take any free slot.
- A friend's profile: at most 1 stream; all non-priority streams together at most
  `max − 1`, so one slot is always left for the owner. With a maximum of 1, friends
  can't stream at all.
- Nothing already playing is stopped.
- A request that doesn't fit waits up to 5 s first: a seek opens the new socket before
  the server has noticed the old one is gone, and without the wait a friend's every
  seek would be refused. Then it closes with 1013 "the server is busy, try again in a
  minute".
- Emby player sessions (the car host) carry an Emby user, not a profile: they count as a
  friend's, unless the Emby user id is listed in `PRIORITY_EMBY_USERS` (comma-separated,
  default empty: the owner's own Emby account), so the owner's own HDR playback there
  isn't refused while friends watch (`auth/deps.py: claimant_for`).

## Continue watching

Per profile (`ProfileWatched`): unfinished, past 10 s, watched within the last 14 days,
not hidden, newest first, at most 6 on home. `POST /api/tube/history/{id}/hide` (204,
idempotent) sets `hidden_at`: the video leaves the row but stays in the history, until a
new progress report for it clears `hidden_at` again. `DELETE /api/tube/history/{id}`
still forgets it altogether.

## Send to car

A phone sends a video to its profile: YouTube's, or an extension's ([extensions.md](extensions.md)); that profile's cars show it. Nothing
plays by itself. The phone's `/send` page and the car's banner and "From your phone"
row are described in AGENTS.md ("Send to car"); this section is the backend.

- `POST /api/inbox/send {url}` (a signed-in device): every link in the text is tried
  (YouTube's Share sends "<title> <link>"), by YouTube's resolver first, then the extensions'.
  Without a video in it → 422 `{reason, message}`: `no_link`, `not_video` (a channel or
  playlist), `failed` (an extension's lookup failed; again may work) or `refused` (an
  extension's own reason, with its `source` and `code`). YouTube's card comes
  from the cached video details. Kept per profile in `ProfileInbox` with all that the car
  draws (newest 10; sending a video again puts it back on top, banner included).
- A link sent to the server's Telegram bot takes the same way ([telegram.md](telegram.md)).
- `POST /api/inbox/resolve {url}`: the same lookup without sending, for the phone's preview.
- `GET /api/inbox` → `{items, cursor}`, newest first (the home row). Each video's
  `position_seconds` is where the profile stopped, as of now.
- `GET /api/inbox/wait?after=<cursor>`: long poll, up to 25 s (nginx's
  `proxy_read_timeout` is 60 s). Returns at once with what's newer than `after` for
  this profile, else as soon as something is sent, else empty `items` and the same
  cursor. The cursor is the newest `sent_at` in microseconds. Waiters are woken by one
  `asyncio.Event` per profile, made on the running loop when first awaited; the route is
  async (no thread) and gives its database connection back for the wait. In memory, one
  server process.
- `POST /api/inbox/{id}/dismiss` (204, idempotent): the banner's ×; the row keeps it.
- The old addresses, `/api/tube/send` and `/api/tube/inbox…`, answer for one more release, with
  YouTube's videos only: a car left open runs the JavaScript it loaded.
- PWA (`frontend/public/manifest.webmanifest`, linked from `index.html`): name, icons
  (192, 512, maskable 512, from the favicon), `display: standalone`, and `share_target`
  `GET /send?title=&text=&url=`. Chrome's DevTools check (`Page.getInstallabilityErrors`)
  reports no errors. No service worker: since Chrome 108 on Android, installing from the
  menu doesn't need one (only Chrome's automatic install prompt still looks for a fetch
  handler). Share targets work once the app is installed, over HTTPS.
