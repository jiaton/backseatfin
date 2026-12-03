"""Followed YouTube playlists: add a video to one on the phone and it's on the car's
home screen (YouTube's own playlists are the way in, without signing in to YouTube).
Who follows is per profile (`PlaylistFollow`); the playlist's items and refresh state
are shared (`PlaylistItem`, `Playlist`). Public and unlisted ones are read anonymously, a
profile's own private ones with its Google account (`Playlist.read_via`)."""

from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta

from sqlmodel import Session, col, delete, select

from app.tube.google_playlists import ITEM_LIMIT, GooglePlaylists
from app.tube.google_ports import OwnPlaylist
from app.tube.google_reads import NO_ACCOUNT, channel_of, may_see
from app.tube.google_service import GoogleActionError
from app.tube.library import NotFollowingError
from app.tube.models import GoogleAccount, Playlist, PlaylistFollow, PlaylistItem, PlaylistRemoval, ReadVia, utcnow
from app.tube.ports import PlaylistCard, PlaylistPage, TubeUnavailableError, VideoCard
from app.tube.service import TubeService
from app.tube.urls import video_thumbnail

# A followed playlist is re-read when the home screen opens and it's older than this:
# a video added on the phone a minute ago is in the car now.
PLAYLIST_FRESH_S = 60


class PlaylistLibrary:
    def __init__(self, tube: TubeService, google: GooglePlaylists | None = None) -> None:
        self._tube = tube
        self._google = google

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
        """The profile's own private playlist is read with its Google account; anything
        else has to be readable by anyone (TubeUnavailableError: it isn't)."""
        playlist = session.get(Playlist, playlist_id)
        own = await self._own_private(session, profile_id, playlist_id)
        page = None
        if own is None and (playlist is None or playlist.read_via == ReadVia.GOOGLE):
            try:
                page = await self._tube.playlist(playlist_id, fresh=True)
            except TubeUnavailableError:
                own = await self._own_private(session, profile_id, playlist_id, fresh=True)  # made private just now?
                if own is None:
                    raise
        if playlist is None:
            playlist = Playlist(
                playlist_id=playlist_id, title=own.title if own else page.playlist.title if page else "",
                channel_name=page.playlist.channel_name if page else None,
            )
        if own is not None:
            self._read_with_google(session, playlist, profile_id, own.title)
        elif page is not None and playlist.read_via == ReadVia.GOOGLE:
            self._read_anonymously(playlist)  # it's public now
        session.add(playlist)
        if session.get(PlaylistFollow, (profile_id, playlist_id)) is None:
            session.add(PlaylistFollow(profile_id=profile_id, playlist_id=playlist_id))
        session.commit()
        session.refresh(playlist)
        if playlist.last_checked_at is None:
            await self.refresh_playlist(session, playlist)
        return playlist

    async def _own_private(self, session: Session, profile_id: int, playlist_id: str, fresh: bool = False) -> OwnPlaylist | None:
        return await self._google.find_private(session, profile_id, playlist_id, fresh) if self._google else None

    def _read_with_google(self, session: Session, playlist: Playlist, profile_id: int, title: str) -> None:
        """From now on with this profile's account. A playlist made private is no longer
        its other followers' (those without that account): they stop following it."""
        if playlist.read_via != ReadVia.GOOGLE:
            owners = select(GoogleAccount.profile_id).where(col(GoogleAccount.channel_id) == channel_of(session, profile_id))
            session.exec(
                delete(PlaylistFollow).where(col(PlaylistFollow.playlist_id) == playlist.playlist_id)
                .where(col(PlaylistFollow.profile_id).not_in(owners))
            )
        playlist.read_via = ReadVia.GOOGLE
        playlist.reader_profile_id = profile_id
        playlist.title = title
        playlist.channel_name = None
        playlist.last_read_at = utcnow()  # the title, for now
        playlist.last_checked_at = None

    def _read_anonymously(self, playlist: Playlist) -> None:
        playlist.read_via = ReadVia.ANONYMOUS
        playlist.reader_profile_id = None
        playlist.last_checked_at = None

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
        """Re-read the playlist, the way it's read (`read_via`)."""
        if playlist.read_via == ReadVia.GOOGLE:
            return await self._refresh_with_google(session, playlist)
        try:
            page = await self._tube.playlist(playlist.playlist_id, fresh=True)
        except TubeUnavailableError as e:
            for profile_id in self._connected_followers(session, playlist.playlist_id):
                if own := await self._own_private(session, profile_id, playlist.playlist_id):
                    self._read_with_google(session, playlist, profile_id, own.title)
                    return await self._refresh_with_google(session, playlist)
            return self._failed(session, playlist, str(e))
        self._store(session, playlist, page.playlist.title, page.videos, {})

    async def _refresh_with_google(self, session: Session, playlist: Playlist) -> None:
        """With its reader's account, else another follower's that has the playlist."""
        errors: list[str] = []
        followers = self._connected_followers(session, playlist.playlist_id) if self._google else []
        for profile_id in sorted(followers, key=lambda p: p != playlist.reader_profile_id):
            assert self._google is not None
            try:
                read = await self._google.read(session, profile_id, playlist.playlist_id)
            except GoogleActionError as e:
                errors.append(NO_ACCOUNT if e.reason in ("not_connected", "reconnect") else e.reason)
                continue
            if read is None:  # public or unlisted now
                try:
                    page = await self._tube.playlist(playlist.playlist_id, fresh=True)
                except TubeUnavailableError as e:
                    return self._failed(session, playlist, str(e))
                self._read_anonymously(playlist)
                return self._store(session, playlist, page.playlist.title, page.videos, {})
            playlist.reader_profile_id = profile_id
            return self._store(session, playlist, read.title, read.videos, read.added_at)
        self._failed(session, playlist, errors[0] if errors else NO_ACCOUNT)

    def _connected_followers(self, session: Session, playlist_id: str) -> Sequence[int]:
        return session.exec(
            select(PlaylistFollow.profile_id)
            .join(GoogleAccount, col(GoogleAccount.profile_id) == col(PlaylistFollow.profile_id))
            .where(col(PlaylistFollow.playlist_id) == playlist_id).order_by(col(PlaylistFollow.followed_at))
        ).all()

    def _failed(self, session: Session, playlist: Playlist, error: str) -> None:
        playlist.last_error = error[:500]
        playlist.last_checked_at = utcnow()
        session.add(playlist)
        session.commit()

    def _store(
        self, session: Session, playlist: Playlist, title: str, videos: Sequence[VideoCard], added_at: Mapping[str, datetime],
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
        """A followed playlist's home row (nothing for a playlist this profile doesn't
        follow, or can't see any more)."""
        playlist = session.get(Playlist, playlist_id)
        if playlist is None or not self.is_following(session, profile_id, playlist_id) or not may_see(session, playlist, profile_id):
            return []
        return self.items(session, playlist_id, limit)

    async def page(self, session: Session, profile_id: int, playlist_id: str) -> PlaylistPage:
        """All of a playlist, in its order. A followed private one: as last read, oldest
        added first (YouTube's order unless it was rearranged)."""
        playlist = session.get(Playlist, playlist_id)
        if playlist is None or playlist.read_via != ReadVia.GOOGLE or not self.is_following(session, profile_id, playlist_id):
            return await self._tube.playlist(playlist_id)
        items = self.shelf(session, profile_id, playlist_id, ITEM_LIMIT)
        return PlaylistPage(PlaylistCard(playlist_id, playlist.title, video_count=len(items)), [
            VideoCard(i.video_id, i.title, i.channel_id, i.channel_name, i.duration_seconds, thumbnail_url=video_thumbnail(i.video_id))
            for i in reversed(items)
        ])

    async def refresh_all(self, session: Session) -> None:
        """Every playlist at least one profile follows (the background loop)."""
        followed = select(PlaylistFollow.playlist_id)
        for playlist in session.exec(select(Playlist).where(col(Playlist.playlist_id).in_(followed))).all():
            await self.refresh_playlist(session, playlist)
