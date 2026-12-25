"""Taking several videos out of one of the profile's own playlists at once (the playlist
page's "Select" and "Remove watched"), and putting a whole batch back.

One video at a time through `google_removals`, which does the work and keeps the records:
a batch is the `PlaylistRemoval` rows with its `batch_id`. The lock is taken per video, so
nobody else's removal waits for a whole batch. Runs to its end inside the request, whether
or not the browser is still there; `progress` says how far it is.

Quota: about 51 units a video, removing and putting back alike, of the project's 10,000 a
day (docs/google.md)."""

import logging
import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Literal

from sqlmodel import Session, col, select

from app.tube.google_removals import PlaylistRemovals, RemovalNotFoundError
from app.tube.google_service import GoogleActionError, GoogleService, Reason
from app.tube.models import PlaylistRemoval

log = logging.getLogger(__name__)

MAX_BATCH = 50
# Every other video would run into the same: the rest isn't tried.
STOPS: frozenset[Reason] = frozenset({"quota", "not_connected", "reconnect", "not_owned"})
# Google not answering this many times in a row stops a batch too (each one is a timeout).
MAX_UNAVAILABLE = 3

ItemStatus = Literal["removed", "already_gone", "restored", "failed", "not_tried"]
Action = Literal["removing", "restoring"]


@dataclass
class ItemResult:
    video_id: str
    status: ItemStatus
    reason: Reason | None = None


@dataclass
class BatchResult:
    batch_id: str
    playlist_id: str
    results: list[ItemResult] = field(default_factory=list)
    # Why it ended early: the results after that are `not_tried`.
    stopped: Reason | None = None


@dataclass
class BatchProgress:
    action: Action
    done: int
    total: int


class PlaylistBatches:
    def __init__(self, google: GoogleService, removals: PlaylistRemovals) -> None:
        self._google = google
        self._removals = removals
        self._progress: dict[tuple[int, str], BatchProgress] = {}

    def progress(self, profile_id: int, playlist_id: str) -> BatchProgress | None:
        """The batch running on this playlist for the profile, if any."""
        return self._progress.get((profile_id, playlist_id))

    async def remove(self, session: Session, profile_id: int, playlist_id: str, video_ids: Sequence[str]) -> BatchResult:
        """GoogleActionError when it stopped before anything was removed."""
        # Under way from here on, also while Google is asked whose it is: a page that lost the
        # answer would take "none" for the end. One that runs already keeps its place.
        key, begun = (profile_id, playlist_id), BatchProgress("removing", 0, len(video_ids))
        self._progress.setdefault(key, begun)
        try:
            await self._removals.check_owned(session, profile_id, playlist_id)
        except BaseException:  # cancelled, too
            if self._progress.get(key) is begun:
                del self._progress[key]
            raise
        batch = BatchResult(uuid.uuid4().hex, playlist_id)

        async def one(video_id: str) -> ItemStatus:
            if self._removals.is_pending(session, profile_id, playlist_id, video_id):
                return "already_gone"  # "remove after play" is on it
            await self._google.access_token(session, profile_id)  # before anything local changes
            try:
                removal = await self._removals.take_out(session, profile_id, playlist_id, video_id, batch.batch_id)
            except GoogleActionError as e:
                if e.reason == "not_found":  # went between looking and deleting
                    self._removals.forget_item(session, playlist_id, video_id)
                    return "already_gone"
                raise
            if removal.playlist_item_id is None:  # it wasn't there: nothing for Undo to put back
                session.delete(removal)
                session.commit()
                return "already_gone"
            return "removed"

        await self._run(profile_id, batch, "removing", [(v, lambda v=v: one(v)) for v in video_ids])
        return batch

    async def undo(self, session: Session, profile_id: int, batch_id: str) -> BatchResult:
        """Put the batch back, the last one removed first: each position was read just
        before its video went, so it's right again once everything removed later is back.
        GoogleActionError when it stopped before anything was put back. What's left can be
        tried again."""
        rows = session.exec(
            select(PlaylistRemoval).where(col(PlaylistRemoval.profile_id) == profile_id)
            .where(col(PlaylistRemoval.batch_id) == batch_id).order_by(col(PlaylistRemoval.id).desc())
        ).all()
        if not rows:
            raise RemovalNotFoundError(batch_id)
        batch = BatchResult(batch_id, rows[0].playlist_id)

        async def one(removal_id: int) -> ItemStatus:
            try:
                await self._removals.undo(session, profile_id, removal_id)
            except RemovalNotFoundError:  # disconnected meanwhile
                raise GoogleActionError("not_connected", "connect Google first") from None
            return "restored"

        # The ids now: the rows themselves can go while Google is asked.
        ids = [(r.video_id, r.id) for r in rows if r.id is not None]
        await self._run(profile_id, batch, "restoring", [(v, lambda i=i: one(i)) for v, i in ids])
        return batch

    async def _run(
        self, profile_id: int, batch: BatchResult, action: Action, steps: Sequence[tuple[str, Callable[[], Awaitable[ItemStatus]]]],
    ) -> None:
        key = (profile_id, batch.playlist_id)
        progress = self._progress[key] = BatchProgress(action, 0, len(steps))
        stopped_by: GoogleActionError | None = None
        unavailable = 0
        try:
            for video_id, step in steps:
                if stopped_by is not None:
                    batch.results.append(ItemResult(video_id, "not_tried"))
                    continue
                try:
                    batch.results.append(ItemResult(video_id, await step()))
                    unavailable = 0
                except GoogleActionError as e:
                    batch.results.append(ItemResult(video_id, "failed", e.reason))
                    unavailable = unavailable + 1 if e.reason == "unavailable" else 0
                    if e.reason in STOPS or unavailable >= MAX_UNAVAILABLE:
                        stopped_by = e
                        batch.stopped = e.reason
                progress.done += 1
        finally:
            if self._progress.get(key) is progress:
                del self._progress[key]
        ok = sum(r.status in ("removed", "already_gone", "restored") for r in batch.results)
        log.info("%s %s of %s videos, playlist %s, profile %s%s", action, ok, len(steps), batch.playlist_id, profile_id,
                 f": stopped by {batch.stopped}" if batch.stopped else "")
        if stopped_by is not None and not ok:
            raise stopped_by
