# Google account: your own playlists, private ones too

Optional, and only with the BackseatFin server ([youtube.md](youtube.md)). Each profile
can connect its own Google account in Settings. Then it can follow its **own playlists**
from a list, **private** ones too (no link needed). For each followed playlist that
account **owns**, you can turn on **"Remove videos after watching"**, and remove a
video from the playlist by hand from the video page or the player's "Up next" (with
Undo).

This uses YouTube's official **Data API v3** with **OAuth 2.0**, with the account owner's
consent, and only for reading and editing that account's playlists. It isn't a browser cookie and has
nothing to do with playback: browsing and playing stay anonymous (yt-dlp, no Google
account), and the stream never sees the token.

Each self-hoster brings their own Google Cloud client (free). It takes about 15 minutes,
once.

## 1. A Google Cloud project with the YouTube Data API

1. Open <https://console.cloud.google.com/>, sign in, and **create a project** (any name,
   e.g. "BackseatFin").
2. **APIs & Services → Library**: search **"YouTube Data API v3"** and **Enable** it.

## 2. The OAuth consent screen

**APIs & Services → OAuth consent screen** (in newer consoles: **Google Auth Platform**):

1. User type **External**.
2. App name (e.g. "BackseatFin"), your address as the support and developer contact.
3. **App domain** (Branding): the app serves its own privacy policy and terms, open without
   signing in. With your app's address (the admin site, `APP_PORT` behind your proxy):

   | Field | Value |
   |---|---|
   | Application home page | `https://bsf.example.com/` |
   | Application privacy policy link | `https://bsf.example.com/privacy` |
   | Application terms of service link | `https://bsf.example.com/terms` |
   | Authorized domains | `example.com` |

   Name yourself on both pages in `.env`, then `docker compose up -d` (left empty, they
   say "the operator of this server"):

   ```sh
   BSF_OPERATOR_NAME="Example Household"
   # An email address or a URL
   BSF_OPERATOR_CONTACT=owner@example.com
   ```

   An older `docker-compose.yml` needs both added under `frontend: environment:`, as in
   the current one. The pages describe BackseatFin as it ships: read them before you
   publish, they are your policy and terms.
4. **Scopes** (Data access): add `https://www.googleapis.com/auth/youtube.force-ssl`
   ("See, edit, and permanently delete your YouTube videos, ratings, comments and
   captions"). It's the narrowest scope that can remove a playlist item; the server asks
   for nothing else.
5. **Test users**: add the Google accounts of everyone who'll connect (you, family).
6. **Publish the app** ("Publishing status: In production" → **Publish app**). Don't skip
   this: while the app is in "Testing", Google expires its refresh tokens after **7
   days**, so every profile would have to connect again each week.

You don't need Google's verification. An unverified app in production works for up to
100 users; each sees "Google hasn't verified this app" once while connecting: **Advanced
→ Go to BackseatFin (unsafe)** → continue. It's your own app on your own server.

## 3. The OAuth client

**APIs & Services → Credentials → Create credentials → OAuth client ID**:

- Application type: **Web application**.
- **Authorized redirect URIs**: your BackseatFin **app's** address (the admin site,
  `APP_PORT` behind your reverse proxy, not the Emby car host) followed by
  `/api/google/callback`, e.g.

  ```
  https://bsf.example.com/api/google/callback
  ```

Create it, and copy the **Client ID** and **Client secret**.

## 4. `.env`

```sh
GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
# Exactly the redirect URI from step 3.
GOOGLE_REDIRECT_URI=https://bsf.example.com/api/google/callback
# Encrypts the stored refresh tokens (32 random bytes, urlsafe base64).
TOKEN_KEY=...
```

Make the key with the image:

```sh
docker compose run --rm --no-deps backend backseatfin-keygen
```

or without it:

```sh
python3 -c "import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
```

Keep the key: without it the stored tokens can't be read, and every profile has to
connect again. It used to be called `GOOGLE_TOKEN_KEY`, and that name still works; to rename it,
keep the same value: under another key the stored tokens can't be read. When both are set,
`TOKEN_KEY` is used, and the log warns if they differ. Then `docker compose up -d`. With all four set, Settings shows **Google
account**; with any missing (or a key that isn't 32 bytes, which the log says), none of
this shows.

## Using it

- **Settings → Google account → Connect Google**, best on a phone signed in to the
  profile (typing a Google password in the car is no fun). Google shows its consent
  page, then you're back in Settings: "Connected as <channel>".
- **Private playlists** are read with your account, the others anonymously as always. Their
  videos still play anonymously, so a *private video* in one isn't listed. A private playlist
  shows its first 200 videos (a public one its first 60), in YouTube's order: oldest added
  first, so in a longer one the newest don't show.
- **Settings → Following → Your playlists** lists your account's own playlists, private ones
  too: Follow with a tap. Each followed one has a switch, "Remove videos after watching". A video watched to
  the end (within 30 s of it, or the last 10% of a video under 5 minutes), wherever it was played, is then removed from every
  followed playlist with the switch on. Playlists of other channels have no switch.
- **Remove from playlist** shows where a video plays from one of your playlists. Removing
  is permanent on YouTube; Undo puts it back at the same position.
- **Several at once**: a playlist's page (home → "See all") has **Select** and **Remove
  watched** on your own playlists, up to 50 videos at a time. Undo puts the whole batch
  back, as long as you stay on the page. Google's daily quota is shared by every profile on
  the server, and removing 50 videos and undoing it uses about half a day's.
- YouTube's own "Watch later" can't be read or edited through the API (Google doesn't
  allow it); a private playlist does the same job.
- **Disconnect** revokes the access at Google and forgets it, with the records of removed
  videos and your private playlists' names and videos (all kept 30 days at most without a
  new read anyway). You still follow those playlists: connecting again fills them. The owner can disconnect
  any profile's account in Members; removing a profile does it too. You can also revoke
  it yourself at <https://myaccount.google.com/permissions>; the app then says
  "Reconnect Google".

## Quota

Google gives each Cloud project 10,000 units a day, shared by every profile. Removing a
video costs about 51 (a lookup, 1, and the delete, 50), Undo 50: roughly 190 removals a
day, plenty for a household. Reading a private playlist costs about 2 per 50 videos each time
(when home opens, and every `FEED_REFRESH_INTERVAL_SECONDS`). If it runs out, removals wait for the next day (Google
resets at midnight Pacific time) and happen then by themselves.

## Security

- The server encrypts each refresh token with AES-256-GCM using `TOKEN_KEY`,
  a fresh random nonce on every write, and the profile ID as authenticated data.
  The database holds the encrypted token and nonce. The operator configures the key
  separately. Access tokens stay in server memory. BackseatFin keeps both tokens out
  of logs, URLs, and browser responses.
- A database-only leak leaves the refresh tokens encrypted. The database also holds
  profile data and cached private playlist information outside that token encryption.
  Someone who controls the running server or obtains both the database and encryption
  key can recover the refresh tokens. A usable token carries the permissions Google
  granted. Connect only on a server whose operator you trust. If you suspect a leak,
  revoke the app's access in your Google Account before reconnecting to a trusted server.
- Connecting is protected by a one-time state (128 random bits, 10 minutes, bound to the
  profile) and PKCE. The server's and the web image's access logs leave out the code and
  state on `/api/google/callback`. Your own reverse proxy may log full addresses: the
  code there is single-use and useless without the client secret and the PKCE verifier,
  but you can drop query strings for that path if you like.
- Nothing Google-related ever answers 401/403, so fail2ban rules on those
  ([reverse-proxy.md](reverse-proxy.md)) never trip over it.
