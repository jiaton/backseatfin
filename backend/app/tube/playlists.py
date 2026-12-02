"""Followed YouTube playlists: add a video to one on the phone and it's on the car's
home screen (YouTube's own playlists are the way in, without signing in to YouTube).
Who follows is per profile (`PlaylistFollow`); the playlist's items and refresh state
are shared (`PlaylistItem`, `Playlist`)."""

from collections.abc import Sequence
from datetime import timedelta

from sqlmodel import Session, col, delete, select

from app.tube.library import NotFollowingError
from app.tube.models import Playlist, PlaylistFollow, PlaylistItem, PlaylistRemoval, utcnow
from app.tube.ports import TubeUnavailableError
from app.tube.service import TubeService

# A followed playlist is re-read when the home screen opens and it's older than this:
# a video added on the phone a minute ago is in the car now.
PLAYLIST_FRESH_S = 60


class PlaylistLibrary:
    def __init__(self, tube: TubeService) -> None:
        self._tube = tube

    def followed(self, session: Session, profile_id: int) -> Sequence[Playlist]:
        return session.exec(
            select(Playlist).join(PlaylistFollow, col(PlaylistFollow.playlist_id) == col(Playlist.playlist_id))
            .where(col(PlaylistFollow.profile_id) == profile_id).order_by(col(PlaylistFollow.followed_at))
        ).all()

    def remove_after_play(self, session: Session, profile_id: int) -> set[str]:
        """The profile's followed playlists with "remove after play" on."""
        return set(session.exec(
            select(PlaylistFollow.playlist_id).where(col(PlaylistFollow.profile_id) == profile_id)
            .where(col(PlaylistFollow.remove_after_play).is_(True))
        ).all())

    def is_following(self, session: Session, profile_id: int, playlist_id: str) -> bool:
        return session.get(PlaylistFollow, (profile_id, playlist_id)) is not None

    async def follow(self, session: Session, profile_id: int, playlist_id: str) -> Playlist:
        playlist = session.get(Playlist, playlist_id)
        if playlist is None:
            page = await self._tube.playlist(playlist_id, fresh=True)  # validates it's readable
            playlist = Playlist(playlist_id=playlist_id, title=page.playlist.title, channel_name=page.playlist.channel_name)
            session.add(playlist)
        if session.get(PlaylistFollow, (profile_id, playlist_id)) is None:
            session.add(PlaylistFollow(profile_id=profile_id, playlist_id=playlist_id))
        session.commit()
        session.refresh(playlist)
        if playlist.last_checked_at is None:
            await self.refresh_playlist(session, playlist)
        return playlist

    def unfollow(self, session: Session, profile_id: int, playlist_id: str) -> None:
        row = session.get(PlaylistFollow, (profile_id, playlist_id))
        if row is None:
            raise NotFollowingError(playlist_id)
        session.delete(row)
        session.commit()
        self.prune_unfollowed(session)

    def prune_unfollowed(self, session: Session) -> None:
        """Playlists nobody follows any more go, with their items."""
        followed = select(PlaylistFollow.playlist_id)
        session.exec(delete(PlaylistItem).where(col(PlaylistItem.playlist_id).not_in(followed)))
        session.exec(delete(Playlist).where(col(Playlist.playlist_id).not_in(followed)))
        session.commit()

    async def refresh_playlist(self, session: Session, playlist: Playlist) -> None:
        """Re-read the playlist. Videos new since last time get "now" as when they were
        seen, so they lead the home row; videos taken out of the playlist go."""
        try:
            page = await self._tube.playlist(playlist.playlist_id, fresh=True)
        except TubeUnavailableError as e:
            playlist.last_error = str(e)[:500]
            playlist.last_checked_at = utcnow()
            session.add(playlist)
            session.commit()
            return
        now = utcnow()
        first_read = playlist.last_checked_at is None
        known = {i.video_id: i for i in session.exec(select(PlaylistItem).where(col(PlaylistItem.playlist_id) == playlist.playlist_id))}
        # Taken out here, not yet on YouTube (google_removals): stays out meanwhile.
        leaving = set(session.exec(
            select(PlaylistRemoval.video_id).where(col(PlaylistRemoval.playlist_id) == playlist.playlist_id)
            .where(col(PlaylistRemoval.state) == "pending")
        ).all())
        videos = [v for v in page.videos if v.id not in leaving]
        ids = [v.id for v in videos]
        for index, video in enumerate(videos):
            item = known.get(video.id)
            if item is None:
                # First read: YouTube lists a playlist oldest-added first, so later = newer.
                seen = now - timedelta(seconds=len(ids) - index) if first_read else now
                item = PlaylistItem(playlist_id=playlist.playlist_id, video_id=video.id, title=video.title, seen_at=seen)
            item.title = video.title
            item.channel_id = video.channel_id
            item.channel_name = video.channel_name
            item.duration_seconds = video.duration_seconds
            session.add(item)
        for gone in set(known) - set(ids):
            session.delete(known[gone])
        playlist.title = page.playlist.title
        playlist.last_error = None
        playlist.last_checked_at = now
        session.add(playlist)
        session.commit()

    async def refresh_stale_playlists(self, session: Session, profile_id: int) -> None:
        """The profile's followed playlists last read over PLAYLIST_FRESH_S ago."""
        cutoff = utcnow() - timedelta(seconds=PLAYLIST_FRESH_S)
        for playlist in self.followed(session, profile_id):
            checked = playlist.last_checked_at
            if checked is None or checked.replace(tzinfo=cutoff.tzinfo) < cutoff:
                await self.refresh_playlist(session, playlist)

    def items(self, session: Session, playlist_id: str, limit: int) -> Sequence[PlaylistItem]:
        return session.exec(
            select(PlaylistItem).where(col(PlaylistItem.playlist_id) == playlist_id)
            .order_by(col(PlaylistItem.seen_at).desc()).limit(limit)
        ).all()

    def shelf(self, session: Session, profile_id: int, playlist_id: str, limit: int) -> Sequence[PlaylistItem]:
        """A followed playlist's home row (nothing for a playlist this profile doesn't follow)."""
        return self.items(session, playlist_id, limit) if self.is_following(session, profile_id, playlist_id) else []

    def shelf_videos(self, session: Session, profile_id: int) -> set[str]:
        """Every video on the profile's playlist rows."""
        followed = select(PlaylistFollow.playlist_id).where(col(PlaylistFollow.profile_id) == profile_id)
        return set(session.exec(select(PlaylistItem.video_id).where(col(PlaylistItem.playlist_id).in_(followed))).all())

    async def refresh_all(self, session: Session) -> None:
        """Every playlist at least one profile follows (the background loop)."""
        followed = select(PlaylistFollow.playlist_id)
        for playlist in session.exec(select(Playlist).where(col(Playlist.playlist_id).in_(followed))).all():
            await self.refresh_playlist(session, playlist)
