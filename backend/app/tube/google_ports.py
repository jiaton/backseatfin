"""A profile's own Google account, for editing its own YouTube playlists and reading its
private ones: the official YouTube Data API v3 with OAuth 2.0 (docs/google.md). Nothing
here is used to play or browse: that stays anonymous (yt-dlp, RSS). Implemented by `google_adapter.py`, the only
file that calls Google."""

from dataclasses import dataclass
from datetime import datetime
from enum import Enum
from typing import Protocol

# The narrowest scope that can delete playlist items (youtube.readonly can't).
SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl"
# YouTube API Services: stored API data is kept 30 days at most without reading it again.
KEEP_DAYS = 30
# The refresh loop deletes it, so it goes a day early: a run's wait (and a short outage)
# never takes it past KEEP_DAYS.
DROP_AFTER_DAYS = KEEP_DAYS - 1


@dataclass(frozen=True)
class TokenGrant:
    access_token: str
    expires_in: int
    # Only on the first consent (prompt=consent makes every connect one).
    refresh_token: str | None
    scope: str


@dataclass(frozen=True)
class GoogleChannel:
    id: str
    title: str


@dataclass(frozen=True)
class RemoteItem:
    """A video's entry in a playlist on YouTube."""

    item_id: str
    video_id: str
    position: int | None


class PlaylistPrivacy(str, Enum):
    PUBLIC = "public"
    UNLISTED = "unlisted"
    PRIVATE = "private"


@dataclass(frozen=True)
class OwnPlaylist:
    """One of the account's own playlists."""

    id: str
    title: str
    privacy: PlaylistPrivacy
    item_count: int | None = None
    thumbnail_url: str | None = None


@dataclass(frozen=True)
class OwnPlaylistItem:
    """A video of the account's own playlist that can be played without signing in."""

    video_id: str
    title: str
    added_at: datetime | None = None
    channel_id: str | None = None
    channel_name: str | None = None


class GoogleError(Exception):
    """Google said no, or couldn't be reached. Messages never carry a token."""


class InvalidGrantError(GoogleError):
    """The refresh token (or the authorization code) is no good: revoked, expired, the
    password changed. The profile has to connect again."""


class ForbiddenError(GoogleError):
    """403 that isn't the quota: the playlist isn't this account's (any more)."""


class NotFoundError(GoogleError):
    pass


class QuotaExceededError(GoogleError):
    """The Cloud project's daily quota is used up (it resets at midnight Pacific time)."""


class GoogleUnavailableError(GoogleError):
    """Network trouble, 5xx, a rate limit: try again later."""


class YouTubeAccountPort(Protocol):
    def authorize_url(self, state: str, code_challenge: str) -> str: ...

    async def exchange(self, code: str, code_verifier: str) -> TokenGrant: ...

    async def refresh(self, refresh_token: str) -> TokenGrant: ...

    async def my_channel(self, access_token: str) -> GoogleChannel: ...

    async def playlist_owners(self, access_token: str, playlist_ids: list[str]) -> dict[str, str]:
        """playlist id → the channel id that owns it (ids Google doesn't show: absent)."""
        ...

    async def list_my_playlists(self, access_token: str) -> list[OwnPlaylist]:
        """The account's own playlists (private ones too), in YouTube's order."""
        ...

    async def list_playlist_items(self, access_token: str, playlist_id: str, limit: int) -> list[OwnPlaylistItem]:
        """The playlist's first `limit` entries in its order, without the private and
        deleted videos among them."""
        ...

    async def video_durations(self, access_token: str, video_ids: list[str]) -> dict[str, int | None]:
        """video id → seconds (None: live or unknown). Videos YouTube doesn't have: absent."""
        ...

    async def list_items(self, access_token: str, playlist_id: str, video_id: str) -> list[RemoteItem]: ...

    async def delete_item(self, access_token: str, item_id: str) -> None: ...

    async def insert_item(self, access_token: str, playlist_id: str, video_id: str, position: int | None) -> str:
        """The new item's id."""
        ...

    async def revoke(self, token: str) -> None: ...
