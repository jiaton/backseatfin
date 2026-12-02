"""A profile's own Google account, for editing its own YouTube playlists: the official
YouTube Data API v3 with OAuth 2.0 (docs/google.md). Nothing here is used to play or
browse: that stays anonymous (yt-dlp, RSS). Implemented by `google_adapter.py`, the only
file that calls Google."""

from dataclasses import dataclass
from typing import Protocol

# The narrowest scope that can delete playlist items (youtube.readonly can't).
SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl"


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

    async def list_items(self, access_token: str, playlist_id: str, video_id: str) -> list[RemoteItem]: ...

    async def delete_item(self, access_token: str, item_id: str) -> None: ...

    async def insert_item(self, access_token: str, playlist_id: str, video_id: str, position: int | None) -> str:
        """The new item's id."""
        ...

    async def revoke(self, token: str) -> None: ...
