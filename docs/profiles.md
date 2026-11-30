# Profiles

The owner's YouTube library is the owner's profile. Up to 10 friend profiles sit next
to it, each with its own history and resume points, followed channels, followed
playlists, watch later, searches and recommendations. Emby and Jellyfin are unchanged:
friends use their own Emby/Jellyfin accounts there.

This page describes the backend as built. The Members screen, the `/join` page, the
profile badge and "switch profile" are frontend work still to come; "send to car" is
planned on top of profiles (see the end).

## For people

- **Owner** (Settings → Members, to come): add a profile (a name), invite (a link plus a
  short code), see each profile's devices, revoke a device, rename or remove a profile.
- **Friend**: opens the invite on the phone; that phone is now signed in to the friend's
  profile. A car is paired as before (QR + 6 digits) and approved from that phone, so
  it joins the approver's profile. A car signed in already that is paired again moves
  to the new approver's profile (its old device is signed out).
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
| `ProfileLater` | (profile_id, video_id) | `latervideo` |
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
   `Playlist` + `PlaylistFollow`, history, watch later, searches), give devices with no
   profile to the owner, and add `DataMigration("profiles-1")`, all in one transaction.
   A row already there is never copied again.
2. Done already: only make sure an owner profile exists.

The old tables stay as they were, unused; their models live only in
`tube/legacy_models.py` for the copy. **Next release:** delete that file and add
`followedchannel`, `watchedvideo`, `latervideo`, `followedplaylist`, `searchquery` to
`core/db.py: REMOVED_TABLES`.

**Deploying it:** back up the prod DB file first.

Tested with a database in the 1.0 schema with rows (`tests/test_profile_migration.py`):
two starts, everything in the owner's profile exactly once, devices owned, old tables
untouched; and against a database made by 1.0's own code.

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

## Send to car (planned, built on profiles)

- `POST /api/tube/send {url}` (a signed-in phone) → parsed like `/link` (a video only) →
  kept per profile (in memory, last 20; `ProfileInbox` rows if the "From your phone"
  shelf should survive a restart: decide with the screen mockups).
- Car: `GET /api/tube/inbox/wait?after=<seq>` long poll (25 s, at once when something
  newer is there), only for that profile's devices. The car shows a banner; nothing
  plays by itself.
- PWA: `manifest.webmanifest` with `share_target` (`GET /send?url=&text=`; YouTube's
  share puts the link in `text`), installable from Chrome on Android.
