"""Who may start a stream (each one is a live ffmpeg encode).

At most `max_concurrent` in all. The owner (their profile's devices and the API key)
takes any free slot. Everyone else (a friend's profile, an Emby player session) gets at
most one stream each, and all of them together at most `max_concurrent - 1`, so one
slot is always left for the owner. Nothing already playing is ever stopped.

A refused claimant waits up to `wait_s` for a slot first: a seek closes the old socket
and opens a new one at once, and the old stream's slot is freed only once the server
notices (within a second or so), which would otherwise refuse a friend's every seek."""

import asyncio
import time
from collections import Counter
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from app.stream.ports import Claimant

SLOT_WAIT_S = 5.0
POLL_S = 0.2


class TooManyStreamsError(Exception):
    pass


class SlotPolicy:
    def __init__(self, max_concurrent: int, wait_s: float = SLOT_WAIT_S) -> None:
        self._max = max_concurrent
        self._wait_s = wait_s
        self._by_key: Counter[str] = Counter()
        self._others = 0  # streams of non-priority claimants

    def allows(self, claimant: Claimant) -> bool:
        if sum(self._by_key.values()) >= self._max:
            return False
        if claimant.priority:
            return True
        return self._by_key[claimant.key] < 1 and self._others < self._max - 1

    @asynccontextmanager
    async def slot(self, claimant: Claimant) -> AsyncIterator[None]:
        # Polled, not a Condition: the wait is rare and short, and an asyncio primitive
        # made at import time would be bound to whichever event loop used it first.
        deadline = time.monotonic() + self._wait_s
        while not self.allows(claimant):
            if time.monotonic() >= deadline:
                raise TooManyStreamsError("the server is busy, try again in a minute")
            await asyncio.sleep(POLL_S)
        self._by_key[claimant.key] += 1
        self._others += 0 if claimant.priority else 1
        try:
            yield
        finally:
            self._by_key[claimant.key] -= 1
            self._others -= 0 if claimant.priority else 1
