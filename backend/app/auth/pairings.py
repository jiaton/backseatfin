"""TV-style pairing codes, in memory: a pairing lives 5 minutes, so losing them on
restart is harmless (see service.py for the flow)."""

import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

PAIRING_TTL = timedelta(minutes=5)
MAX_PENDING_PAIRINGS = 10


class TooManyPairingsError(Exception):
    pass


class UnknownCodeError(Exception):
    pass


@dataclass
class _Pairing:
    code: str
    expires_at: datetime
    token: str | None = None  # set on approval, cleared once delivered
    delivered: bool = False


@dataclass
class PairingRegistry:
    """In-memory: a pairing lives 5 minutes, so losing them on restart is harmless."""

    clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc)
    _by_id: dict[str, _Pairing] = field(default_factory=dict)

    def _prune(self) -> None:
        now = self.clock()
        for pid in [pid for pid, p in self._by_id.items() if p.expires_at <= now]:
            del self._by_id[pid]

    def start(self) -> tuple[str, _Pairing]:
        self._prune()
        pending = sum(1 for p in self._by_id.values() if p.token is None)
        if pending >= MAX_PENDING_PAIRINGS:
            raise TooManyPairingsError("too many pending pairings, try again in a few minutes")
        active_codes = {p.code for p in self._by_id.values()}
        code = f"{secrets.randbelow(10**6):06d}"
        while code in active_codes:
            code = f"{secrets.randbelow(10**6):06d}"
        pairing = _Pairing(code=code, expires_at=self.clock() + PAIRING_TTL)
        pid = secrets.token_urlsafe(16)
        self._by_id[pid] = pairing
        return pid, pairing

    def find_pending_by_code(self, code: str) -> _Pairing:
        self._prune()
        for p in self._by_id.values():
            if p.code == code and p.token is None:
                return p
        raise UnknownCodeError("no pending pairing with that code (expired or mistyped)")

    def take(self, pairing_id: str) -> tuple[str, str | None]:
        """(status, token) — token only on the first poll after approval."""
        self._prune()
        p = self._by_id.get(pairing_id)
        if p is None or p.delivered:
            return "expired", None
        if p.token is None:
            return "pending", None
        p.delivered = True
        token, p.token = p.token, None
        del self._by_id[pairing_id]
        return "approved", token
