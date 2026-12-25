"""Recommendations from what a profile does, nothing else: more from channels it
watches often (or, early on, most recently) but doesn't follow, older videos of channels
it follows, and fresh results for what it searches for repeatedly (twice within 30
days). Nothing it has watched or already sees on the home screen. Computed in the
background (several YouTube lookups) and cached per profile."""

import asyncio
import logging
import time
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import timedelta

from sqlmodel import Session, col, select

from app.tube.models import (
    ChannelFollow, FeedVideo, PlaylistFollow, PlaylistItem, ProfileSearch, ProfileWatched, utcnow,
)
from app.tube.ports import SearchKind, TubeUnavailableError, VideoCard
from app.tube.service import InvalidIdError, TubeService

log = logging.getLogger(__name__)

RECOMMEND_TTL_S = 1800
FIRST_WAIT_S = 3.0
LIMIT = 24
SEARCH_HISTORY = 50
# Watched at least this often and not followed: "you seem to like this channel".
OFTEN = 2
# Searched at least this often within this many days: "you're interested in this".
SEARCH_REPEATS = 2
SEARCH_DAYS = 30


@dataclass(frozen=True)
class Inputs:
    """What the profile did, read from the database before asking YouTube."""

    often: list[str]  # channels watched often, not followed
    followed: list[str]  # followed channels, most watched first
    searches: list[str]
    exclude: set[str]  # videos watched or on the home screen already


def read_inputs(s: Session, profile_id: int) -> Inputs:
    watched = s.exec(
        select(ProfileWatched).where(col(ProfileWatched.profile_id) == profile_id)
        .order_by(col(ProfileWatched.watched_at).desc()).limit(200)
    ).all()
    followed = list(s.exec(select(ChannelFollow.channel_id).where(col(ChannelFollow.profile_id) == profile_id)).all())
    playlists = select(PlaylistFollow.playlist_id).where(col(PlaylistFollow.profile_id) == profile_id)
    exclude = (
        {w.video_id for w in watched}
        | set(s.exec(select(FeedVideo.video_id).where(col(FeedVideo.channel_id).in_(followed))).all())
        | set(s.exec(select(PlaylistItem.video_id).where(col(PlaylistItem.playlist_id).in_(playlists))).all())
    )
    # A search is an interest only when it's repeated, and only for a while: one-off
    # searches (a quick look-up) say little.
    searches = s.exec(
        select(ProfileSearch).where(col(ProfileSearch.profile_id) == profile_id)
        .where(col(ProfileSearch.count) >= SEARCH_REPEATS)
        .where(col(ProfileSearch.last_at) >= utcnow() - timedelta(days=SEARCH_DAYS))
        .order_by(col(ProfileSearch.count).desc(), col(ProfileSearch.last_at).desc()).limit(2)
    ).all()
    by_channel = Counter(w.channel_id for w in watched if w.channel_id)
    often = [c for c, n in by_channel.most_common() if n >= OFTEN and c not in followed][:3]
    # Early on nothing is watched twice: the channels watched most recently fill in.
    for w in watched:
        if len(often) >= 3:
            break
        if w.channel_id and w.channel_id not in followed and w.channel_id not in often:
            often.append(w.channel_id)
    return Inputs(
        often=often,
        # Their newest are in the feed already; the ones you watch most first.
        followed=sorted(followed, key=lambda c: -by_channel[c])[:3],
        searches=[q.query for q in searches],
        exclude=exclude,
    )


class Recommender:
    def __init__(self, tube: TubeService, clock: Callable[[], float] = time.monotonic) -> None:
        self._tube = tube
        self._clock = clock
        # Per profile: the last list and when it was made, and the one computing now.
        self._cached: dict[int, tuple[list[VideoCard], float]] = {}
        self._tasks: dict[int, asyncio.Task[list[VideoCard]]] = {}

    # --- search history (an input) ------------------------------------------------------

    def record_search(self, session: Session, profile_id: int, query: str) -> None:
        key = " ".join(query.lower().split())[:200]
        if not key:
            return
        row = session.get(ProfileSearch, (profile_id, key)) or ProfileSearch(profile_id=profile_id, query=key, count=0)
        row.count += 1
        row.last_at = utcnow()
        session.add(row)
        session.commit()
        stale = session.exec(
            select(ProfileSearch).where(col(ProfileSearch.profile_id) == profile_id)
            .order_by(col(ProfileSearch.last_at).desc()).offset(SEARCH_HISTORY)
        ).all()
        for row in stale:
            session.delete(row)
        session.commit()

    # --- recommendations ----------------------------------------------------------------

    def invalidate(self, profile_id: int) -> None:
        """Something changed (followed, watched): recompute on the profile's next ask."""
        if profile_id in self._cached:
            self._cached[profile_id] = (self._cached[profile_id][0], float("-inf"))

    def forget(self, profile_id: int) -> None:
        self._cached.pop(profile_id, None)
        self._tasks.pop(profile_id, None)

    async def recommendations(self, session: Session, profile_id: int) -> list[VideoCard]:
        cached = self._cached.get(profile_id)
        if cached is not None and self._clock() - cached[1] < RECOMMEND_TTL_S:
            return cached[0]
        task = self._tasks.get(profile_id)
        if task is None or task.done():
            task = asyncio.create_task(self._compute(read_inputs(session, profile_id)), name=f"tube-recommend-{profile_id}")
            task.add_done_callback(lambda t: self._store(profile_id, t))
            self._tasks[profile_id] = task
        if cached is not None:
            return cached[0]  # a little stale while the new ones come in
        try:
            return await asyncio.wait_for(asyncio.shield(task), FIRST_WAIT_S)
        except TimeoutError:
            return []

    def _store(self, profile_id: int, task: asyncio.Task[list[VideoCard]]) -> None:
        if self._tasks.get(profile_id) is not task:
            return  # the profile was removed meanwhile
        if task.cancelled() or task.exception():
            if not task.cancelled():
                log.warning("recommendations failed: %s", task.exception())
            return
        self._cached[profile_id] = (task.result(), self._clock())

    async def _compute(self, inputs: Inputs) -> list[VideoCard]:
        sources: list[list[VideoCard]] = []
        for channel_id in inputs.often:
            sources.append(await self._channel_videos(channel_id, 0, 10))
        for channel_id in inputs.followed:
            sources.append(await self._channel_videos(channel_id, 5, 20))
        for q in inputs.searches:
            sources.append(await self._search(q))
        return pick(sources, inputs.exclude, LIMIT)

    async def _channel_videos(self, channel_id: str, start: int, end: int) -> list[VideoCard]:
        try:
            return (await self._tube.channel(channel_id)).videos[start:end]
        except (TubeUnavailableError, InvalidIdError) as e:
            # Neither the channel nor the message, which can name it: what is watched is personal.
            log.info("recommend: a channel failed: %s", type(e).__name__)
            return []

    async def _search(self, query: str) -> list[VideoCard]:
        try:
            return (await self._tube.search(query, SearchKind.VIDEOS)).videos[:10]
        except TubeUnavailableError as e:
            # Neither the search words nor the message, which can hold them: they're personal.
            log.info("recommend: a search failed: %s", type(e).__name__)
            return []


def pick(sources: Sequence[Iterable[VideoCard]], exclude: set[str], limit: int) -> list[VideoCard]:
    """Round-robin over the sources (so no single one fills the row), skipping excluded
    and repeated videos and live streams."""
    iterators = [iter(s) for s in sources]
    seen = set(exclude)
    out: list[VideoCard] = []
    while iterators and len(out) < limit:
        for it in list(iterators):
            for card in it:
                if card.id not in seen and not card.is_live:
                    seen.add(card.id)
                    out.append(card)
                    break
            else:
                iterators.remove(it)
            if len(out) >= limit:
                break
    return out
