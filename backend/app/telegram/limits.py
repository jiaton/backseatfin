import time
from collections import deque
from collections.abc import Callable

PER_MINUTE = 10


class ChatLimit:
    """How many messages of a chat are answered: PER_MINUTE in any 60 s."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._taken: dict[int, deque[float]] = {}
        self._told: set[int] = set()

    def take(self, chat_id: int) -> bool:
        now = self._clock()
        for chat, times in list(self._taken.items()):
            while times and times[0] <= now - 60:
                times.popleft()
            if not times:  # nothing is kept of a chat that went quiet
                del self._taken[chat]
                self._told.discard(chat)
        times = self._taken.setdefault(chat_id, deque())
        if len(times) >= PER_MINUTE:
            return False
        times.append(now)
        self._told.discard(chat_id)
        return True

    def tell(self, chat_id: int) -> bool:
        """Whether to say so: once, until the chat is answered again."""
        first = chat_id not in self._told
        self._told.add(chat_id)
        return first
