"""Loading a video's details from YouTube, which now and then answers the server with a
bot check ("Sign in to confirm you're not a bot") and lets the same video through seconds
later. A viewer's load tries again a little later as another YouTube app; background loads
never do, and leave a blocked video alone for a while."""

import asyncio
import logging
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Sequence

from app.tube.cache import TtlCache
from app.tube.formats import has_picture
from app.tube.ports import TubeBlockedError, TubeNoFormatsError, TubeUnavailableError, VideoDetails

log = logging.getLogger(__name__)

# Which YouTube apps yt-dlp asks as, per attempt (None = its own default: tv_samsung and
# visionos in 2026.12). Only ones that give separate H.264 and sound without signing in
# or a PO token: web_safari, mweb and tv don't (checked 2026-12). ios_producer and
# visionos need no JavaScript challenge either, so the first retry is the quick one.
ATTEMPT_CLIENTS: tuple[tuple[str, ...] | None, ...] = (
    None,
    ("ios_producer", "visionos"),
    ("ios_producer", "tv_downgraded"),
)
VIEWER_ATTEMPTS = len(ATTEMPT_CLIENTS)
# Before attempts 2 and 3. A blocked attempt takes ~1.2 s, so three end after ~7 s.
RETRY_DELAYS_S = (1.5, 2.0)
# No retry starts that would, at the last attempt's pace, end later than this.
GIVE_UP_AFTER_S = 8.0
# Background loads leave a blocked video alone this long, doubling each time it's blocked.
BACKOFF_FIRST_S = 600.0
BACKOFF_MAX_S = 3600.0


class Backoff:
    """Per key: how long to stay away after a failure (doubling, forgotten on success)."""

    def __init__(self, clock: Callable[[], float], max_keys: int = 300) -> None:
        self._clock = clock
        self._max = max_keys
        self._waits: OrderedDict[str, tuple[float, float]] = OrderedDict()  # key → (until, delay)

    def active(self, key: str) -> bool:
        return key in self._waits and self._clock() < self._waits[key][0]

    def failed(self, key: str) -> None:
        delay = min(self._waits[key][1] * 2, BACKOFF_MAX_S) if key in self._waits else BACKOFF_FIRST_S
        self._waits[key] = (self._clock() + delay, delay)
        self._waits.move_to_end(key)
        while len(self._waits) > self._max:
            self._waits.popitem(last=False)

    def reset(self, key: str) -> None:
        self._waits.pop(key, None)


class VideoLoader:
    """`extract(video_id, clients)` is the blocking yt-dlp call. One load per video at a
    time, its attempts one after the other."""

    def __init__(
        self, extract: Callable[[str, Sequence[str] | None], VideoDetails], ttl: Callable[[VideoDetails], float],
        clock: Callable[[], float] = time.monotonic, sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._extract = extract
        self._ttl = ttl
        self._clock = clock
        self._sleep = sleep
        self._cache: TtlCache[VideoDetails] = TtlCache(300, clock)
        self._backoff = Backoff(clock)
        # The attempts a load may make; a viewer joining a background load raises it.
        self._attempts: dict[str, int] = {}

    def peek(self, video_id: str) -> VideoDetails | None:
        return self._cache.peek(video_id)

    def known(self, video_id: str) -> VideoDetails | None:
        """Details whose stream URLs may have expired: title, channel and length still hold."""
        return self._cache.peek(video_id, expired=True)

    def drop(self, video_id: str) -> None:
        self._cache.drop(video_id)

    def backing_off(self, video_id: str) -> bool:
        return self._backoff.active(video_id)

    async def load(self, video_id: str, attempts: int = VIEWER_ATTEMPTS) -> VideoDetails:
        if (hit := self._cache.peek(video_id)) is not None:
            return hit
        self._attempts[video_id] = max(attempts, self._attempts.get(video_id, 1))
        return await self._cache.get(video_id, lambda: self._load(video_id), self._ttl)

    async def _load(self, video_id: str) -> VideoDetails:
        try:
            details = await self._try(video_id)
        except TubeBlockedError:
            self._backoff.failed(video_id)
            raise
        finally:
            self._attempts.pop(video_id, None)
        self._backoff.reset(video_id)
        return details

    async def _try(self, video_id: str) -> VideoDetails:
        started = self._clock()
        attempt = 0
        blocked: TubeBlockedError | None = None
        while True:
            clients = ATTEMPT_CLIENTS[attempt]
            attempt += 1
            attempt_started = self._clock()
            try:
                details = await asyncio.to_thread(self._extract, video_id, clients)
                if blocked is None or has_picture(details.formats):
                    return details
                # The app that got through gave nothing the car can play, but the ones asked
                # before were blocked: still "blocked, try again", not a video that can't start.
                log.info("video %s: clients %s after a bot check: nothing to play", video_id, ",".join(clients or ()))
            except TubeBlockedError as e:
                blocked = e
                # Counted by the deploy report: one line per bot check, no URLs.
                log.info("bot check: video %s attempt %d clients %s", video_id, attempt, ",".join(clients or ("default",)))
            except TubeNoFormatsError:
                if blocked is None:
                    raise
                log.info("video %s: clients %s after a bot check: no formats", video_id, ",".join(clients or ()))
            except TubeUnavailableError as e:
                if blocked is None:
                    raise
                # What another app says after a bot check ("not available on this app")
                # may not be true of the video: it stays "blocked, try again".
                log.info("video %s: clients %s after a bot check: %s", video_id, ",".join(clients or ()), str(e)[:200])
                raise blocked from e
            if attempt >= self._attempts.get(video_id, 1):
                raise blocked
            now = self._clock()
            delay = RETRY_DELAYS_S[attempt - 1]
            if now - started + delay + (now - attempt_started) > GIVE_UP_AFTER_S:
                raise blocked
            await self._sleep(delay)
