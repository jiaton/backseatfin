"""Mapping stored rows and YouTube cards to API shapes (shared by both routers)."""

from collections.abc import Iterable

from fastapi import HTTPException, status
from sqlmodel import Session

from app.container import tube_history
from app.tube.models import Channel, FeedVideo, Playlist, PlaylistItem, ProfileInbox, ProfileLater, ProfileWatched
from app.tube.ports import TubeUnavailableError, VideoCard
from app.tube.schemas import TubeChannelCardOut, TubePlaylistCardOut, TubeVideoCardOut
from app.tube.service import InvalidIdError
from app.tube.urls import video_thumbnail


def http_error(e: Exception) -> HTTPException:
    if isinstance(e, InvalidIdError):
        return HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e))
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
    session: Session, profile_id: int, row: ProfileWatched | ProfileLater | ProfileInbox | FeedVideo | PlaylistItem,
) -> TubeVideoCardOut:
    return TubeVideoCardOut(
        id=row.video_id, title=row.title, channel_id=row.channel_id, channel_name=row.channel_name,
        duration_seconds=row.duration_seconds, thumbnail_url=video_thumbnail(row.video_id),
        position_seconds=tube_history.resume_position(session, profile_id, row.video_id),
        published_at=getattr(row, "published_at", None), view_count=getattr(row, "view_count", None),
    )


def channel_card(row: Channel) -> TubeChannelCardOut:
    return TubeChannelCardOut(id=row.channel_id, name=row.name, avatar_url=row.avatar_url)


def playlist_card(row: Playlist, first_video: str | None = None) -> TubePlaylistCardOut:
    return TubePlaylistCardOut(
        id=row.playlist_id, title=row.title, channel_name=row.channel_name,
        thumbnail_url=video_thumbnail(first_video) if first_video else None,
    )
