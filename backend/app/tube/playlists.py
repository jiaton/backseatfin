"""Followed YouTube playlists: add a video to one on the phone and it's on the car's
home screen (YouTube's own playlists are the way in, without signing in to YouTube).
Who follows is per profile (`PlaylistFollow`); the playlist's items and refresh state
are shared (`PlaylistItem`, `Playlist`). Public and unlisted ones are read anonymously, a
profile's own private ones with its Google account (`Playlist.read_via`)."""

import logging
from collections.abc import Sequence
from datetime import timedelta

from sqlmodel import Session, col, delete, select

from app.tube.google_playlists import ITEM_LIMIT, GooglePlaylists
from app.tube.google_ports import OwnPlaylist
from app.tube.google_reads import NO_ACCOUNT, channel_of, may_see, visible_title
from app.tube.google_service import TRY_LATER, GoogleActionError
from app.tube.library import NotFollowingError
from app.tube.models import GoogleAccount, Playlist, PlaylistFollow, PlaylistItem, ReadVia, utcnow
from app.tube.playlist_items import store_read
from app.tube.ports import PlaylistCard, PlaylistPage, TubeUnavailableError, VideoCard
from app.tube.service import TubeService
from app.tube.urls import video_thumbnail

log = logging.getLogger(__name__)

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
        else has to be readable by anyone (TubeUnavailableError: it isn't; GoogleActionError:
        nor could Google say whether it's the profile's own)."""
        own, google_down = None, None
        try:
            own = await self._google.find_private(session, profile_id, playlist_id, fresh=True) if self._google else None
        except GoogleActionError as e:
            google_down = e if e.reason in TRY_LATER else None
        playlist, page = session.get(Playlist, playlist_id), None
        if own is None and (playlist is None or playlist.read_via == ReadVia.GOOGLE):
            try:
                page = await self._tube.playlist(playlist_id, fresh=True)
            except TubeUnavailableError:
                if google_down:
                    raise google_down from None
                raise
            playlist = session.get(Playlist, playlist_id)
        # From here to the commit nothing is awaited: a write never waits for the network.
        if playlist is None:
            playlist = Playlist(playlist_id=playlist_id, title="")
        if own is not None:
            self._read_with_google(session, playlist, profile_id, own.title)
        elif page is not None:
            self._read_anonymously(playlist)  # a private one's public now
            playlist.title, playlist.channel_name = page.playlist.title, page.playlist.channel_name
        session.add(playlist)
        if session.get(PlaylistFollow, (profile_id, playlist_id)) is None:
            session.add(PlaylistFollow(profile_id=profile_id, playlist_id=playlist_id))
        session.commit()
        session.refresh(playlist)
        if playlist.last_checked_at is None:
            await self.refresh_playlist(session, playlist)
        return playlist

    async def _made_private(self, session: Session, playlist_id: str) -> tuple[int, OwnPlaylist] | None:
        """The connected follower whose own private playlist this is now. The cached list
        only says whom to ask: others lose their follow by this, so it's read again."""
        for profile_id in self._connected_followers(session, playlist_id) if self._google else []:
            assert self._google is not None
            try:
                if await self._google.find_private(session, profile_id, playlist_id):
                    if own := await self._google.find_private(session, profile_id, playlist_id, fresh=True):
                        return profile_id, own
            except GoogleActionError as e:
                log.info("own playlists of profile %s unknown for now: %s", profile_id, e.reason)
        return None

    def _read_with_google(self, session: Session, playlist: Playlist, profile_id: int, title: str) -> None:
        """From now on with this profile's account. A playlist made private is no longer
        its other followers' (those without that account): they stop following it.
        (The caller commits, before awaiting anything.)"""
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
            private = await self._made_private(session, playlist.playlist_id)
            if private is None:
                return self._failed(session, playlist, str(e))
            self._read_with_google(session, playlist, private[0], private[1].title)
            session.add(playlist)
            session.commit()
            return await self._refresh_with_google(session, playlist)
        store_read(session, playlist, page.playlist.title, page.videos, {})

    async def _refresh_with_google(self, session: Session, playlist: Playlist) -> None:
        """With its reader's account, else another follower's that has the playlist. One
        no account can read may be public by now: then anyone can."""
        errors: list[str] = []
        public = False
        followers = self._connected_followers(session, playlist.playlist_id) if self._google else []
        for profile_id in sorted(followers, key=lambda p: p != playlist.reader_profile_id):
            assert self._google is not None
            try:
                read = await self._google.read(session, profile_id, playlist.playlist_id)
            except GoogleActionError as e:
                errors.append(NO_ACCOUNT if e.reason in ("not_connected", "reconnect") else e.reason)
                continue
            if read is None:
                public = True
                break
            playlist.reader_profile_id = profile_id
            return store_read(session, playlist, read.title, read.videos, read.added_at)
        if public or not TRY_LATER.intersection(errors):
            try:
                page = await self._tube.playlist(playlist.playlist_id, fresh=True)
            except TubeUnavailableError:
                errors = ["unavailable"] if public else errors
            else:
                self._read_anonymously(playlist)
                return store_read(session, playlist, page.playlist.title, page.videos, {})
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
        return PlaylistPage(PlaylistCard(playlist_id, visible_title(session, playlist, profile_id) or "", video_count=len(items)), [
            VideoCard(i.video_id, i.title, i.channel_id, i.channel_name, i.duration_seconds, thumbnail_url=video_thumbnail(i.video_id))
            for i in reversed(items)
        ])

    async def refresh_all(self, session: Session) -> None:
        """Every playlist at least one profile follows (the background loop)."""
        followed = select(PlaylistFollow.playlist_id)
        for playlist in session.exec(select(Playlist).where(col(Playlist.playlist_id).in_(followed))).all():
            await self.refresh_playlist(session, playlist)
