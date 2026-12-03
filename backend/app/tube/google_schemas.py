from typing import Literal

from pydantic import BaseModel, Field

from app.core.types import UtcDatetime
from app.tube.google_ports import PlaylistPrivacy


class GoogleStatusOut(BaseModel):
    available: bool = Field(description="The server has Google set up (docs/google.md); false: hide all of it")
    connected: bool
    channel_title: str | None = None
    needs_reconnect: bool = Field(False, description="Google refused the stored sign-in: show \"Reconnect Google\"")
    connected_at: UtcDatetime | None = None


class GoogleAccountStateOut(GoogleStatusOut):
    """One profile's Google account (Members, the owner's)."""

    profile_id: int


class GoogleConnectOut(BaseModel):
    url: str = Field(description="Google's consent page: go there (top-level navigation); it comes back to /settings?google=…")


class GooglePlaylistOut(BaseModel):
    """One of the account's own playlists, to follow with PUT /api/tube/playlists/{id}/follow."""

    playlist_id: str
    title: str
    privacy: PlaylistPrivacy
    item_count: int | None = None
    thumbnail_url: str | None = None
    following: bool
    remove_after_play: bool = Field(description="Videos are removed from it on YouTube once watched (only when following)")


class GoogleErrorDetail(BaseModel):
    reason: Literal["not_connected", "reconnect", "not_owned", "not_found", "quota", "unavailable"]
    message: str


class GoogleErrorOut(BaseModel):
    """409 (not_connected, reconnect, not_owned, not_found) or 503 (quota, unavailable)."""

    detail: GoogleErrorDetail
