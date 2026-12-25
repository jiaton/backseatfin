"""One-time codes that link a chat to a profile. In memory, like a pairing: they live 10
minutes, so losing them at a restart is harmless."""

import secrets
import time
from collections.abc import Callable

CODE_TTL_S = 600


class LinkCodes:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        # profile → (code, until): a profile's new code replaces its last one.
        self._live: dict[int, tuple[str, float]] = {}

    def issue(self, profile_id: int) -> str:
        code = secrets.token_urlsafe(16)  # 128 bits, in the letters a t.me link may carry
        self._live[profile_id] = (code, self._clock() + CODE_TTL_S)
        return code

    def take(self, code: str) -> int | None:
        """The code's profile, once; None when it's wrong, used or too old."""
        for profile_id, (live, until) in list(self._live.items()):
            if secrets.compare_digest(live.encode(), code.encode()):
                del self._live[profile_id]
                return profile_id if self._clock() < until else None
        return None

    def drop(self, profile_id: int) -> None:
        self._live.pop(profile_id, None)
