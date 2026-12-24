"""Taking videos out of a profile's own YouTube playlists, and putting them back.

- After watching: a video turning finished (history.FINISHED_TAIL_S) queues a removal
  from each of the profile's followed playlists that have "remove after play" on and
  hold it (`PlaylistItem`), wherever it was played. The toggle can only be turned on
  for a playlist the account owns; a 403 later turns it off.
- By hand: `remove_now` (the video page, the player's Up next), synchronously; several at
  once in `google_batches.py`.
- Undo: back in at the position it had (`PlaylistRemoval.position`).

The queue (`PlaylistRemoval`) runs at once in a task and again from the feed refresh
loop: MAX_TRIES for errors, a quota day waits for midnight Pacific time, and a profile
needing to reconnect waits for that. The local playlist row goes at once (home's shelf
updates now) and comes back if the removal fails or is undone."""

import asyncio
import logging
from collections.abc import Callable, Coroutine, Sequence
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from sqlmodel import Session, col, select

from app.failure import place
from app.tube.google_ports import DROP_AFTER_DAYS, ForbiddenError, GoogleError
from app.tube.google_service import GoogleActionError, GoogleService, action_error
from app.tube.models import Playlist, PlaylistFollow, PlaylistItem, PlaylistRemoval, ReadVia, utcnow

log = logging.getLogger(__name__)

MAX_TRIES = 5
# How long the player can still learn a video was removed (and offer Undo).
RECENT_S = 6 * 3600
QUOTA_DAY = ZoneInfo("America/Los_Angeles")


def next_quota_day(now: datetime) -> datetime:
    """Google's daily quota resets at midnight Pacific time."""
    local = now.astimezone(QUOTA_DAY)
    midnight = datetime.combine(local.date() + timedelta(days=1), datetime.min.time(), QUOTA_DAY)
    return midnight + timedelta(minutes=5)


def _aware(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=utcnow().tzinfo)


def _restore_item(session: Session, removal: PlaylistRemoval) -> None:
    """The local playlist row back (while anyone still follows the playlist)."""
    if not removal.title or session.get(Playlist, removal.playlist_id) is None:
        return
    if session.get(PlaylistItem, (removal.playlist_id, removal.video_id)) is None:
        session.add(PlaylistItem(
            playlist_id=removal.playlist_id, video_id=removal.video_id, title=removal.title,
            channel_id=removal.channel_id, channel_name=removal.channel_name,
            duration_seconds=removal.duration_seconds, seen_at=removal.seen_at or utcnow(),
        ))


def _give_up(session: Session, removal: PlaylistRemoval) -> None:
    """The removal's record goes; one still waiting puts its video back on the shelf. Not
    on one read through Google: its next read does (this copy may be too old to keep)."""
    playlist = session.get(Playlist, removal.playlist_id)
    if removal.state == "pending" and playlist is not None and playlist.read_via != ReadVia.GOOGLE:
        _restore_item(session, removal)
    session.delete(removal)


def prune_removals(session: Session) -> None:
    """Data from YouTube's API isn't kept longer than KEEP_DAYS, whatever its state."""
    for removal in session.exec(
        select(PlaylistRemoval).where(col(PlaylistRemoval.created_at) < utcnow() - timedelta(days=DROP_AFTER_DAYS))
    ).all():
        _give_up(session, removal)
    session.commit()


class NotFollowingPlaylistError(Exception):
    pass


class RemovalNotFoundError(Exception):
    pass


class PlaylistRemovals:
    def __init__(
        self, google: GoogleService, session_factory: Callable[[], Session], changed: Callable[[str], None] = lambda _: None,
    ) -> None:
        """`changed`: told a playlist's id when it changed on YouTube (copies of it are old)."""
        self._google = google
        self._session_factory = session_factory
        self._changed = changed
        self._lock = asyncio.Lock()
        self._tasks: set[asyncio.Task] = set()

    def _spawn(self, coro: Coroutine) -> None:
        task = asyncio.get_running_loop().create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    # --- the switch -------------------------------------------------------------------

    async def set_remove_after_play(self, session: Session, profile_id: int, playlist_id: str, on: bool) -> PlaylistFollow:
        follow = session.get(PlaylistFollow, (profile_id, playlist_id))
        if follow is None:
            raise NotFollowingPlaylistError(playlist_id)
        if on:
            await self._google.access_token(session, profile_id)  # not connected / reconnect → its error
            if playlist_id not in await self._google.owned(session, profile_id, [playlist_id], fresh=True):
                raise GoogleActionError("not_owned", "this playlist isn't your Google account's")
        follow.remove_after_play = on
        session.add(follow)
        session.commit()
        session.refresh(follow)
        return follow

    def _switch_off(self, session: Session, profile_id: int, playlist_id: str) -> None:
        self._google.mark_not_owned(profile_id, playlist_id)
        follow = session.get(PlaylistFollow, (profile_id, playlist_id))
        if follow is not None and follow.remove_after_play:
            follow.remove_after_play = False
            session.add(follow)
            log.info("playlist %s isn't profile %s's account's (403): remove-after-play off", playlist_id, profile_id)

    # --- queueing ---------------------------------------------------------------------

    def after_finished(self, session: Session, profile_id: int, video_id: str) -> list[PlaylistRemoval]:
        """The video just turned finished: queue its removal from the profile's
        followed playlists with the switch on that hold it, and start on them."""
        playlist_ids = session.exec(
            select(PlaylistItem.playlist_id)
            .join(PlaylistFollow, col(PlaylistFollow.playlist_id) == col(PlaylistItem.playlist_id))
            .where(col(PlaylistFollow.profile_id) == profile_id)
            .where(col(PlaylistFollow.remove_after_play).is_(True))
            .where(col(PlaylistItem.video_id) == video_id)
        ).all()
        queued = []
        for playlist_id in playlist_ids:
            if self._open(session, profile_id, playlist_id, video_id):
                continue
            queued.append(self._queue(session, profile_id, playlist_id, video_id, auto=True))
        session.commit()
        if queued:
            self._spawn(self._run_in_own_session())
        return queued

    def is_pending(self, session: Session, profile_id: int, playlist_id: str, video_id: str) -> bool:
        return self._open(session, profile_id, playlist_id, video_id) is not None

    def leaving(self, session: Session, profile_id: int, playlist_id: str) -> set[str]:
        """The videos queued to go from this playlist, still in it on YouTube."""
        return set(session.exec(
            select(PlaylistRemoval.video_id).where(col(PlaylistRemoval.profile_id) == profile_id)
            .where(col(PlaylistRemoval.playlist_id) == playlist_id).where(col(PlaylistRemoval.state) == "pending")
        ).all())

    def _open(self, session: Session, profile_id: int, playlist_id: str, video_id: str) -> PlaylistRemoval | None:
        return session.exec(
            select(PlaylistRemoval).where(col(PlaylistRemoval.profile_id) == profile_id)
            .where(col(PlaylistRemoval.playlist_id) == playlist_id).where(col(PlaylistRemoval.video_id) == video_id)
            .where(col(PlaylistRemoval.state) == "pending")
        ).first()

    def _queue(self, session: Session, profile_id: int, playlist_id: str, video_id: str, auto: bool) -> PlaylistRemoval:
        removal = PlaylistRemoval(profile_id=profile_id, playlist_id=playlist_id, video_id=video_id, auto=auto)
        if item := session.get(PlaylistItem, (playlist_id, video_id)):
            removal.title = item.title
            removal.channel_id = item.channel_id
            removal.channel_name = item.channel_name
            removal.duration_seconds = item.duration_seconds
            removal.seen_at = item.seen_at
            session.delete(item)
        session.add(removal)
        return removal

    # --- running ----------------------------------------------------------------------

    async def _run_in_own_session(self) -> None:
        try:
            with self._session_factory() as session:
                await self.run_pending(session)
        except Exception as e:
            log.error("playlist removals failed: %s", place(e))  # never its message (an address, a token)

    async def run_pending(self, session: Session) -> None:
        """Every queued removal that is due (the task after queueing; the refresh loop)."""
        async with self._lock:
            now = utcnow()
            for removal in session.exec(
                select(PlaylistRemoval).where(col(PlaylistRemoval.state) == "pending").order_by(col(PlaylistRemoval.id))
            ).all():
                if removal.next_try_at is not None and _aware(removal.next_try_at) > now:
                    continue
                try:
                    await self._perform(session, removal)
                except GoogleActionError as e:
                    self._failed_try(session, removal, e)
                session.commit()

    async def _perform(self, session: Session, removal: PlaylistRemoval) -> None:
        token = await self._google.access_token(session, removal.profile_id)
        try:
            items = await self._google.port.list_items(token, removal.playlist_id, removal.video_id)
            for item in items:
                await self._google.port.delete_item(token, item.item_id)
        except ForbiddenError as e:
            self._switch_off(session, removal.profile_id, removal.playlist_id)
            raise action_error(e) from None
        except GoogleError as e:
            raise action_error(e) from None
        if items:
            removal.playlist_item_id = items[0].item_id
            removal.position = min((i.position for i in items if i.position is not None), default=None)
        self._changed(removal.playlist_id)
        removal.state = "done"
        removal.done_at = utcnow()
        removal.last_error = None
        session.add(removal)

    def _failed_try(self, session: Session, removal: PlaylistRemoval, e: GoogleActionError) -> None:
        removal.last_error = e.reason
        if e.reason in ("reconnect", "not_connected"):
            pass  # waits for the profile to connect again (disconnecting drops the queue)
        elif e.reason == "quota":
            removal.next_try_at = next_quota_day(utcnow())
        elif e.reason == "unavailable" and removal.tries + 1 < MAX_TRIES:
            removal.tries += 1
        else:  # not owned, gone, or out of tries
            removal.tries += 1
            removal.state = "failed"
            _restore_item(session, removal)
            log.info("removing %s from playlist %s failed: %s", removal.video_id, removal.playlist_id, e.reason)
        session.add(removal)

    # --- by hand, and undo --------------------------------------------------------------

    async def remove_now(self, session: Session, profile_id: int, playlist_id: str, video_id: str) -> PlaylistRemoval:
        """Remove at once. Any failure leaves everything as it was (and says why)."""
        await self.check_owned(session, profile_id, playlist_id)
        removal = await self.take_out(session, profile_id, playlist_id, video_id)
        if removal.playlist_item_id is not None:
            return removal
        # It wasn't there. Asked again because the first answer was lost? Then that removal is
        # the one: only it knows the place, for Undo and `continue_at`. (A batch keeps no
        # record of a video that wasn't there: google_batches.)
        earlier = next((
            r for r in self.recent(session, profile_id, video_id)
            if r.playlist_id == playlist_id and r.state == "done" and r.playlist_item_id is not None
        ), None)
        if earlier is None:
            return removal
        session.delete(removal)
        session.commit()
        session.refresh(earlier)
        return earlier

    async def check_owned(self, session: Session, profile_id: int, playlist_id: str) -> None:
        await self._google.access_token(session, profile_id)  # not connected / reconnect → its error
        if playlist_id not in await self._google.owned(session, profile_id, [playlist_id]):
            raise GoogleActionError("not_owned", "this playlist isn't your Google account's")

    def forget_item(self, session: Session, playlist_id: str, video_id: str) -> None:
        """The local row of a video that's no longer in the playlist on YouTube."""
        if item := session.get(PlaylistItem, (playlist_id, video_id)):
            session.delete(item)
            session.commit()
        self._changed(playlist_id)

    async def take_out(
        self, session: Session, profile_id: int, playlist_id: str, video_id: str, batch_id: str | None = None,
    ) -> PlaylistRemoval:
        """remove_now, after check_owned."""
        async with self._lock:
            removal = self._open(session, profile_id, playlist_id, video_id) or self._queue(
                session, profile_id, playlist_id, video_id, auto=False,
            )
            removal.auto = False
            removal.batch_id = batch_id
            session.commit()
            try:
                await self._perform(session, removal)
            except GoogleActionError:
                _restore_item(session, removal)
                session.delete(removal)
                session.commit()
                raise
            session.commit()
            session.refresh(removal)
            return removal

    async def undo(self, session: Session, profile_id: int, removal_id: int) -> PlaylistRemoval:
        """Put it back where it was. A removal not done yet is just dropped."""
        async with self._lock:
            removal = session.get(PlaylistRemoval, removal_id)
            if removal is None or removal.profile_id != profile_id:
                raise RemovalNotFoundError(removal_id)
            if removal.state == "done":
                token = await self._google.access_token(session, profile_id)
                try:
                    await self._google.port.insert_item(token, removal.playlist_id, removal.video_id, removal.position)
                except ForbiddenError as e:
                    self._switch_off(session, profile_id, removal.playlist_id)
                    session.commit()
                    raise action_error(e) from None
                except GoogleError as e:
                    raise action_error(e) from None
                self._changed(removal.playlist_id)
            if removal.state != "undone":
                removal.state = "undone"
                _restore_item(session, removal)
                session.add(removal)
                session.commit()
                session.refresh(removal)
            return removal

    def recent(self, session: Session, profile_id: int, video_id: str) -> Sequence[PlaylistRemoval]:
        """This video's removals for the profile in the last RECENT_S, newest first
        (what the player's Up next says, with Undo); undone ones left out."""
        return session.exec(
            select(PlaylistRemoval).where(col(PlaylistRemoval.profile_id) == profile_id)
            .where(col(PlaylistRemoval.video_id) == video_id).where(col(PlaylistRemoval.state) != "undone")
            .where(col(PlaylistRemoval.created_at) >= utcnow() - timedelta(seconds=RECENT_S))
            .order_by(col(PlaylistRemoval.id).desc())
        ).all()

    def continue_at(
        self, session: Session, profile_id: int, playlist_id: str, video_id: str,
        seen: Sequence[datetime | None] | None, length: int,
    ) -> int | None:
        """Where a list goes on after a video this profile took out of it (recently, not
        undone): the index of the video that came after it. `seen`: a shelf's seen times
        (newest first); None: YouTube's order (the position it had there). None: unknown."""
        removal = next((r for r in self.recent(session, profile_id, video_id) if r.playlist_id == playlist_id), None)
        if removal is None:
            return None
        if seen is not None:
            if removal.seen_at is None:
                return None
            before = _aware(removal.seen_at)
            return next((i for i, t in enumerate(seen) if t is not None and _aware(t) < before), length)
        return removal.position if removal.position is not None and removal.position <= length else None

    async def forget_profile(self, session: Session, profile_id: int) -> None:
        """Disconnected: nothing queued can run and nothing can be undone any more."""
        async with self._lock:  # not under a removal that is running
            for removal in session.exec(select(PlaylistRemoval).where(col(PlaylistRemoval.profile_id) == profile_id)).all():
                _give_up(session, removal)
            session.commit()
