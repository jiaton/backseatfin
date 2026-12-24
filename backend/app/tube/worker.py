"""Background loop: re-read followed channels and playlists, retry playlist removals
(Google), drop old Google data, keep Google channel names current, prune the image cache,
then load ffmpeg again and run the extensions' steps."""

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable

from sqlmodel import Session

from app.failure import place
from app.tube.google_reads import prune_reads
from app.tube.google_removals import PlaylistRemovals, prune_removals
from app.tube.google_service import GoogleService
from app.tube.google_titles import keep_titles_current
from app.tube.library import TubeLibrary
from app.tube.playlists import PlaylistLibrary
from app.tube.service import TubeService

log = logging.getLogger(__name__)

RefreshStep = Callable[[Session], Awaitable[None]]
# A step that hangs must not stop the rounds (they also delete old Google data in time).
STEP_TIMEOUT_S = 600


class FeedRefreshLoop:
    def __init__(
        self, library: TubeLibrary, playlists: PlaylistLibrary, tube: TubeService,
        session_factory: Callable[[], Session], interval_seconds: int, removals: PlaylistRemovals | None = None,
        google: GoogleService | None = None,
    ) -> None:
        self._removals = removals
        self._google = google
        self._library = library
        self._playlists = playlists
        self._tube = tube
        self._session_factory = session_factory
        self._interval = interval_seconds
        self._task: asyncio.Task | None = None
        self._steps: list[tuple[str, RefreshStep]] = []

    def add_step(self, name: str, step: RefreshStep) -> None:
        """Run every round, after the feeds (loading ffmpeg, the extensions' steps)."""
        self._steps.append((name, step))

    def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name="tube-feed-refresh")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task

    async def _run(self) -> None:
        while True:
            try:
                with self._session_factory() as session:
                    prune_removals(session)
                    prune_reads(session)
                    await keep_titles_current(session, self._google)
                    await self._library.refresh_all(session)
                    await self._playlists.refresh_all(session)
                    if self._removals is not None:  # retries, and what waited for a new quota day
                        await self._removals.run_pending(session)
                self._tube.prune_images()
            except Exception as e:
                # Not log.exception: an HTTP client's error has the whole address in its message.
                log.error("feed refresh iteration failed: %s", place(e))
            for name, step in self._steps:
                await self._run_step(name, step)
            await asyncio.sleep(self._interval)

    async def _run_step(self, name: str, step: RefreshStep) -> None:
        try:
            with self._session_factory() as session:
                async with asyncio.timeout(STEP_TIMEOUT_S):
                    await step(session)
        except Exception as e:
            log.error("refresh step failed (%s): %s", name, place(e))
