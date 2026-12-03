"""Storing what a followed playlist holds, however it was read (playlists.py)."""

from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta

from sqlmodel import Session, col, select

from app.tube.models import Playlist, PlaylistItem, PlaylistRemoval, utcnow
from app.tube.ports import VideoCard


def store_read(
    session: Session, playlist: Playlist, title: str, videos: Sequence[VideoCard], added_at: Mapping[str, datetime],
) -> None:
    """What the playlist holds now. Videos new since last time were added when YouTube
    says (`added_at`), else "now", so they lead the home row; the ones taken out go."""
    now = utcnow()
    first_read = playlist.last_checked_at is None
    known = {i.video_id: i for i in session.exec(select(PlaylistItem).where(col(PlaylistItem.playlist_id) == playlist.playlist_id))}
    # Taken out here, not yet on YouTube (google_removals): stays out meanwhile.
    leaving = set(session.exec(
        select(PlaylistRemoval.video_id).where(col(PlaylistRemoval.playlist_id) == playlist.playlist_id)
        .where(col(PlaylistRemoval.state) == "pending")
    ).all())
    # By id: a playlist can hold a video twice.
    listed = {v.id: v for v in videos if v.id not in leaving}
    for index, video in enumerate(listed.values()):
        item = known.get(video.id)
        if item is None:
            # First read: YouTube lists a playlist oldest-added first, so later = newer.
            seen = added_at.get(video.id) or (now - timedelta(seconds=len(listed) - index) if first_read else now)
            item = PlaylistItem(playlist_id=playlist.playlist_id, video_id=video.id, title=video.title, seen_at=seen)
        item.title = video.title
        item.channel_id = video.channel_id
        item.channel_name = video.channel_name
        item.duration_seconds = video.duration_seconds
        session.add(item)
    for gone in set(known) - set(listed):
        session.delete(known[gone])
    playlist.title = title
    playlist.last_error = None
    playlist.last_checked_at = playlist.last_read_at = now
    session.add(playlist)
    session.commit()
