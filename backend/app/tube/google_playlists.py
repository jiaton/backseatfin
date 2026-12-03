"""Reading a profile's own YouTube playlists with its Google account: the list to pick
from, and the videos of the private ones (the others are read anonymously, which costs
no quota). Only metadata: playing stays anonymous."""

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from sqlmodel import Session

from app.tube.google_ports import GoogleError, OwnPlaylist, PlaylistPrivacy
from app.tube.google_reads import channel_of
from app.tube.google_service import GoogleActionError, GoogleService, action_error
from app.tube.ports import VideoCard
from app.tube.urls import video_thumbnail

log = logging.getLogger(__name__)

MINE_TTL_S = 300
# A read costs 2 quota units per 50 videos, and home re-reads a playlist it opens on.
ITEM_LIMIT = 200


@dataclass(frozen=True)
class OwnPlaylistRead:
    title: str
    videos: list[VideoCard]
    # video id → when it was added to the playlist
    added_at: dict[str, datetime]


@dataclass(frozen=True)
class _Mine:
    channel_id: str
    playlists: list[OwnPlaylist]
    expires: float


class GooglePlaylists:
    def __init__(self, google: GoogleService, clock: Callable[[], float] = time.time) -> None:
        self._google = google
        self._clock = clock
        self._mine: dict[int, _Mine] = {}

    def forget(self, profile_id: int) -> None:
        self._mine.pop(profile_id, None)

    async def _token(self, session: Session, profile_id: int) -> tuple[str, str]:
        """(access token, the channel it is for)."""
        token = await self._google.access_token(session, profile_id)
        return token, self._check_channel(session, profile_id)

    def _check_channel(self, session: Session, profile_id: int, expected: str | None = None) -> str:
        """Disconnected (or another account) while Google was asked: its answer isn't kept."""
        channel = channel_of(session, profile_id)
        if channel is None or (expected is not None and channel != expected):
            raise GoogleActionError("not_connected", "connect Google first")
        return channel

    async def mine(self, session: Session, profile_id: int, fresh: bool = False) -> list[OwnPlaylist]:
        """The account's own playlists, in YouTube's order (cached MINE_TTL_S)."""
        token, channel = await self._token(session, profile_id)
        hit = self._mine.get(profile_id)
        if hit and not fresh and hit.channel_id == channel and hit.expires > self._clock():
            return hit.playlists
        try:
            playlists = await self._google.port.list_my_playlists(token)
        except GoogleError as e:
            raise action_error(e) from None
        self._check_channel(session, profile_id, channel)
        self._mine[profile_id] = _Mine(channel, playlists, self._clock() + MINE_TTL_S)
        return playlists

    async def find_private(self, session: Session, profile_id: int, playlist_id: str, fresh: bool = False) -> OwnPlaylist | None:
        """The profile's own private playlist with this id. None: it isn't one, or Google
        can't say now."""
        try:
            playlists = await self.mine(session, profile_id, fresh)
        except GoogleActionError as e:
            log.info("own playlists of profile %s unknown for now: %s", profile_id, e.reason)
            return None
        return next((p for p in playlists if p.id == playlist_id and p.privacy is PlaylistPrivacy.PRIVATE), None)

    async def read(self, session: Session, profile_id: int, playlist_id: str) -> OwnPlaylistRead | None:
        """The private playlist's videos. None: it isn't private any more."""
        own = next((p for p in await self.mine(session, profile_id) if p.id == playlist_id), None)
        if own is None:
            raise GoogleActionError("not_found", "your Google account has no such playlist")
        if own.privacy is not PlaylistPrivacy.PRIVATE:
            return None
        token, channel = await self._token(session, profile_id)
        try:
            items = await self._google.port.list_playlist_items(token, playlist_id, ITEM_LIMIT)
            durations = await self._google.port.video_durations(token, list(dict.fromkeys(i.video_id for i in items)))
        except GoogleError as e:
            raise action_error(e) from None
        self._check_channel(session, profile_id, channel)
        items = [i for i in items if i.video_id in durations]  # the others are unavailable
        return OwnPlaylistRead(
            title=own.title,
            videos=[
                VideoCard(
                    id=i.video_id, title=i.title, channel_id=i.channel_id, channel_name=i.channel_name,
                    duration_seconds=durations[i.video_id], thumbnail_url=video_thumbnail(i.video_id),
                )
                for i in items
            ],
            added_at={i.video_id: i.added_at for i in items if i.added_at},
        )
