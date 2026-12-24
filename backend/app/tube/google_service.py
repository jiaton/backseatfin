"""A profile's Google account: connecting (OAuth 2.0 + PKCE), its tokens, and which
playlists it owns. Removing videos from those playlists is `google_removals.py`.

Credentials: the refresh token is stored encrypted (`core/secrets.py`), access tokens are
kept in memory only. Neither is ever logged, put in a URL or handed to the frontend, and
nothing here touches playback or yt-dlp."""

import base64
import hashlib
import logging
import secrets
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Literal

from sqlmodel import Session, col, select, update

from app.core import secrets as secret_store
from app.tube.google_ports import (
    SCOPE,
    ForbiddenError,
    GoogleError,
    InvalidGrantError,
    NotFoundError,
    QuotaExceededError,
    YouTubeAccountPort,
)
from app.tube.google_reads import forget_reads, read_again_soon
from app.tube.models import GoogleAccount, PlaylistFollow, utcnow

log = logging.getLogger(__name__)

# What its refresh tokens are encrypted for (core/secrets.py). Never change it: the stored
# ones would stop opening.
SECRET_PURPOSE = "google"
STATE_TTL_S = 600
MAX_STATES = 200
# Refresh an access token this long before Google says it expires.
REFRESH_MARGIN_S = 60
OWNER_TTL_S = 1800

Reason = Literal["not_connected", "reconnect", "not_owned", "not_found", "quota", "unavailable"]
# Google's trouble, not the account's: the same call works later.
TRY_LATER: frozenset[Reason] = frozenset({"quota", "unavailable"})


class GoogleActionError(Exception):
    """What a Google action ran into, as the API words it (google_routes: 409 / 503).
    Never a 401/403: those are for our own credentials (fail2ban)."""

    def __init__(self, reason: Reason, message: str = "") -> None:
        super().__init__(message or reason)
        self.reason: Reason = reason


def action_error(e: GoogleError) -> GoogleActionError:
    if isinstance(e, QuotaExceededError):
        return GoogleActionError("quota", "YouTube's daily quota for this server is used up; it resets at midnight Pacific time")
    if isinstance(e, ForbiddenError):
        return GoogleActionError("not_owned", "this playlist isn't your Google account's")
    if isinstance(e, NotFoundError):
        return GoogleActionError("not_found", "YouTube doesn't know that playlist or video")
    if isinstance(e, InvalidGrantError):
        return GoogleActionError("reconnect", "connect Google again")
    return GoogleActionError("unavailable", "YouTube didn't answer; try again in a minute")


class ConnectError(Exception):
    """The callback couldn't connect an account (→ /settings?google=failed)."""


@dataclass
class _Pending:
    profile_id: int
    verifier: str
    expires: float


def _challenge(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


class GoogleService:
    def __init__(self, port: YouTubeAccountPort, key: bytes, clock: Callable[[], float] = time.time) -> None:
        self._port = port
        self._key = key
        self._clock = clock
        self._states: dict[str, _Pending] = {}
        self._access: dict[int, tuple[str, float]] = {}
        self._owners: dict[tuple[int, str], tuple[bool, float]] = {}

    @property
    def port(self) -> YouTubeAccountPort:
        """For google_removals and google_titles (same domain): calls that need an access_token() first."""
        return self._port

    # --- the account ------------------------------------------------------------------

    def account(self, session: Session, profile_id: int) -> GoogleAccount | None:
        return session.get(GoogleAccount, profile_id)

    def accounts(self, session: Session) -> list[GoogleAccount]:
        return list(session.exec(select(GoogleAccount)).all())

    def start_connect(self, profile_id: int) -> str:
        """Google's consent page for this profile. The state (128 random bits) is the
        callback's credential: kept here 10 min, used once, bound to the profile."""
        now = self._clock()
        for state in [s for s, p in self._states.items() if p.expires <= now]:
            del self._states[state]
        while len(self._states) >= MAX_STATES:
            del self._states[next(iter(self._states))]
        state = secrets.token_urlsafe(16)
        verifier = secrets.token_urlsafe(48)
        self._states[state] = _Pending(profile_id, verifier, now + STATE_TTL_S)
        return self._port.authorize_url(state, _challenge(verifier))

    def _take_state(self, state: str | None) -> _Pending | None:
        pending = self._states.pop(state, None) if state else None
        return pending if pending and pending.expires > self._clock() else None

    def drop_state(self, state: str | None) -> None:
        """Consent declined: that state is spent."""
        self._take_state(state)

    async def finish_connect(self, session: Session, code: str | None, state: str | None) -> int:
        """The callback: the code for tokens, the account's channel, the row. Returns the
        profile it connected; ConnectError for a bad/expired/used state or any refusal."""
        pending = self._take_state(state)
        if pending is None:
            raise ConnectError("unknown or expired state")
        if not code:
            raise ConnectError("no code")
        try:
            grant = await self._port.exchange(code, pending.verifier)
            if SCOPE not in grant.scope.split():
                raise ConnectError("the YouTube permission was not granted")
            if not grant.refresh_token:
                raise ConnectError("Google sent no refresh token")
            channel = await self._port.my_channel(grant.access_token)
        except GoogleError as e:
            log.warning("Google connect failed for profile %s: %s", pending.profile_id, e)
            raise ConnectError(str(e)) from None
        except ConnectError as e:
            log.warning("Google connect failed for profile %s: %s", pending.profile_id, e)
            raise
        profile_id = pending.profile_id
        row = session.get(GoogleAccount, profile_id)
        if row is not None and row.channel_id != channel.id:
            self._switch_off_all(session, profile_id)  # another account: its playlists aren't
            forget_reads(session, profile_id)
        row = row or GoogleAccount(profile_id=profile_id, channel_id=channel.id, channel_title=channel.title,
                                   refresh_token_enc="", scopes="")
        row.channel_id = channel.id
        row.channel_title = channel.title
        row.refresh_token_enc = secret_store.encrypt(self._key, SECRET_PURPOSE, profile_id, grant.refresh_token)
        row.scopes = grant.scope
        row.connected_at = row.title_read_at = utcnow()
        row.needs_reconnect = False
        row.last_error = None
        session.add(row)
        read_again_soon(session, profile_id)
        session.commit()
        self._access[profile_id] = (grant.access_token, self._clock() + grant.expires_in)
        self._forget_owners(profile_id)
        log.info("Google account connected for profile %s", profile_id)
        return profile_id

    async def disconnect(self, session: Session, profile_id: int) -> None:
        """Revoke at Google (best effort: the row goes either way), then forget it."""
        row = session.get(GoogleAccount, profile_id)
        self._access.pop(profile_id, None)
        self._forget_owners(profile_id)
        if row is None:
            return
        try:
            await self._port.revoke(secret_store.decrypt(self._key, SECRET_PURPOSE, profile_id, row.refresh_token_enc))
        except GoogleError as e:
            log.warning("Google revoke for profile %s failed (forgotten anyway): %s", profile_id, e)
        except Exception:  # noqa: BLE001 (a token we can't decrypt can't be revoked either)
            log.warning("Google revoke for profile %s skipped: the stored token doesn't open", profile_id)
        self._switch_off_all(session, profile_id)
        forget_reads(session, profile_id)
        session.delete(row)
        session.commit()
        log.info("Google account disconnected for profile %s", profile_id)

    def _switch_off_all(self, session: Session, profile_id: int) -> None:
        session.exec(update(PlaylistFollow).where(col(PlaylistFollow.profile_id) == profile_id).values(remove_after_play=False))

    async def access_token(self, session: Session, profile_id: int) -> str:
        """A live access token (refreshed under REFRESH_MARGIN_S left). invalid_grant →
        needs_reconnect, and nothing is tried again until the profile reconnects."""
        row = session.get(GoogleAccount, profile_id)
        if row is None:
            raise GoogleActionError("not_connected", "connect Google first")
        if row.needs_reconnect:
            raise GoogleActionError("reconnect", "connect Google again")
        cached = self._access.get(profile_id)
        if cached and cached[1] - self._clock() > REFRESH_MARGIN_S:
            return cached[0]
        try:
            grant = await self._port.refresh(secret_store.decrypt(self._key, SECRET_PURPOSE, profile_id, row.refresh_token_enc))
        except (InvalidGrantError, secret_store.TokenKeyError) as e:  # revoked, or TOKEN_KEY was changed
            row.needs_reconnect = True
            row.last_error = str(e)[:300]
            session.add(row)
            session.commit()
            self._access.pop(profile_id, None)
            log.warning("profile %s's refresh token is no good: reconnect needed", profile_id)
            raise GoogleActionError("reconnect", "connect Google again") from None
        except GoogleError as e:
            raise action_error(e) from None
        if grant.refresh_token:  # Google rotated it
            row.refresh_token_enc = secret_store.encrypt(self._key, SECRET_PURPOSE, profile_id, grant.refresh_token)
            session.add(row)
            session.commit()
        self._access[profile_id] = (grant.access_token, self._clock() + grant.expires_in)
        return grant.access_token

    # --- ownership --------------------------------------------------------------------

    def _forget_owners(self, profile_id: int) -> None:
        for key in [k for k in self._owners if k[0] == profile_id]:
            del self._owners[key]

    def mark_not_owned(self, profile_id: int, playlist_id: str) -> None:
        self._owners[(profile_id, playlist_id)] = (False, self._clock() + OWNER_TTL_S)

    def cached_owned(self, profile_id: int, playlist_id: str) -> bool | None:
        hit = self._owners.get((profile_id, playlist_id))
        return hit[0] if hit and hit[1] > self._clock() else None

    async def owned(self, session: Session, profile_id: int, playlist_ids: Iterable[str], fresh: bool = False) -> set[str]:
        """Which of these playlists the profile's account owns (playlists.list: its
        channelId is the connected channel), cached OWNER_TTL_S per (profile,
        playlist). Not connected, reconnect needed or Google unreachable: none
        (nothing cached then, so the next ask tries again)."""
        ids = list(dict.fromkeys(playlist_ids))
        row = session.get(GoogleAccount, profile_id)
        if row is None or row.needs_reconnect or not ids:
            return set()
        owned = set()
        ask = []
        for pid in ids:
            hit = None if fresh else self.cached_owned(profile_id, pid)
            if hit is None:
                ask.append(pid)
            elif hit:
                owned.add(pid)
        if ask:
            try:
                owners = await self._port.playlist_owners(await self.access_token(session, profile_id), ask)
            except (GoogleActionError, GoogleError) as e:
                log.info("playlist ownership for profile %s unknown for now: %s", profile_id, e)
                return owned
            expires = self._clock() + OWNER_TTL_S
            for pid in ask:
                mine = owners.get(pid) == row.channel_id
                self._owners[(profile_id, pid)] = (mine, expires)
                if mine:
                    owned.add(pid)
        return owned
