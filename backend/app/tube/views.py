"""Mapping stored rows and YouTube cards to API shapes (shared by both routers)."""

import re
from collections.abc import Iterable

from fastapi import HTTPException, status
from sqlmodel import Session

from app.container import google_service, tube_history
from app.tube.google_reads import NeedsGoogle, needs_google, visible_title
from app.tube.models import Channel, FeedVideo, Playlist, PlaylistItem, ProfileInbox, ProfileWatched
from app.tube.ports import TubeBlockedError, TubeUnavailableError, VideoCard
from app.tube.schemas import TubeBlockedDetail, TubeBlockedOut, TubeChannelCardOut, TubePlaylistCardOut, TubeVideoCardOut
from app.tube.service import BLOCKED_REASON, InvalidIdError
from app.tube.urls import video_thumbnail


# What plays next when a video ends: a YouTube playlist (its order) or a followed
# playlist's home row (newest added first).
PLAY_LIST = re.compile(r"^(playlist|shelf):([A-Za-z0-9_-]{10,64})$")
# Lists that are gone, still in old links (history, bookmarks): nothing plays next.
REMOVED_LISTS = {"later"}


def list_playlist(play_list: str | None) -> str | None:
    """The playlist id of a `list` (playlist:<id> or shelf:<id>), else None."""
    m = PLAY_LIST.match(play_list or "")
    return m.group(2) if m else None


# What http_error answers a bot check with, for the routes' API schema.
BLOCKED = {status.HTTP_503_SERVICE_UNAVAILABLE: {"model": TubeBlockedOut}}


def http_error(e: Exception) -> HTTPException:
    if isinstance(e, InvalidIdError):
        return HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e))
    if isinstance(e, TubeBlockedError):
        detail = TubeBlockedDetail(reason=BLOCKED_REASON, message=str(e))
        return HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail.model_dump())
    if isinstance(e, TubeUnavailableError):
        # 404, not 5xx: YouTube said no (private, removed…); the page shows the reason.
        return HTTPException(status.HTTP_404_NOT_FOUND, str(e))
    raise TypeError(f"unmapped error {e!r}")


def cards(session: Session, profile_id: int, videos: Iterable[VideoCard]) -> list[TubeVideoCardOut]:
    """YouTube's cards with the profile's resume positions."""
    return [
        TubeVideoCardOut.model_validate(c).model_copy(
            update={"position_seconds": tube_history.resume_position(session, profile_id, c.id)}
        )
        for c in videos
    ]


def stored(
    session: Session, profile_id: int, row: ProfileWatched | ProfileInbox | FeedVideo | PlaylistItem,
) -> TubeVideoCardOut:
    return TubeVideoCardOut(
        id=row.video_id, title=row.title, channel_id=row.channel_id, channel_name=row.channel_name,
        duration_seconds=row.duration_seconds, thumbnail_url=video_thumbnail(row.video_id),
        position_seconds=tube_history.resume_position(session, profile_id, row.video_id),
        published_at=getattr(row, "published_at", None), view_count=getattr(row, "view_count", None),
    )


def channel_card(row: Channel) -> TubeChannelCardOut:
    return TubeChannelCardOut(id=row.channel_id, name=row.name, avatar_url=row.avatar_url)


def playlist_needs(session: Session, profile_id: int, row: Playlist) -> NeedsGoogle | None:
    """What the profile has to do for this followed playlist (nothing it can do while the
    server has no Google set up)."""
    return needs_google(session, row, profile_id) if google_service else None


def playlist_card(session: Session, profile_id: int, row: Playlist, first_video: str | None = None) -> TubePlaylistCardOut:
    return TubePlaylistCardOut(
        id=row.playlist_id, title=visible_title(session, row, profile_id), channel_name=row.channel_name,
        thumbnail_url=video_thumbnail(first_video) if first_video else None,
    )
