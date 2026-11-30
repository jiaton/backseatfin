"""Invites: a one-use code that signs a browser in to a profile (a friend's phone).

The code is 8 characters from a 31-letter alphabet without 0/O/1/I/L (~40 bits), shown
as XXXX-XXXX, valid 7 days. Only its SHA-256 is stored. A wrong, expired or used code is
"not found" (404 at the route, never 401/403: a friend with an old link must not get
banned). Guessing is capped globally: after MAX_FAILURES wrong codes within
FAILURE_WINDOW every redeem is refused (429) until the oldest failure is old enough."""

import hashlib
import secrets
from collections import deque
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

from sqlmodel import Session, col, delete, select

from app.auth.models import Invite, Profile
from app.auth.profiles import ProfileNotFoundError

ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
CODE_LENGTH = 8
INVITE_TTL = timedelta(days=7)
MAX_FAILURES = 10
FAILURE_WINDOW = timedelta(minutes=10)


class UnknownInviteError(Exception):
    pass


class TooManyInviteFailuresError(Exception):
    pass


def normalize(code: str) -> str:
    """What the code is, however it was typed: case, dashes and spaces don't count."""
    return "".join(ch for ch in code.upper() if ch.isalnum())


def display(code: str) -> str:
    return f"{code[:4]}-{code[4:]}"


def _hash(code: str) -> str:
    return hashlib.sha256(normalize(code).encode()).hexdigest()


def _aware(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


class InviteService:
    def __init__(self, clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc)) -> None:
        self._clock = clock
        self._failures: deque[datetime] = deque()  # in memory: a restart forgives

    def create(self, session: Session, profile_id: int) -> tuple[str, datetime]:
        """A new code for the profile, replacing its live one. Returns (XXXX-XXXX,
        expires_at); the code itself is never stored."""
        if session.get(Profile, profile_id) is None:
            raise ProfileNotFoundError(f"profile {profile_id} not found")
        self._drop_unused(session, profile_id)
        code = "".join(secrets.choice(ALPHABET) for _ in range(CODE_LENGTH))
        invite = Invite(profile_id=profile_id, code_hash=_hash(code), expires_at=self._clock() + INVITE_TTL)
        session.add(invite)
        session.commit()
        return display(code), invite.expires_at

    def cancel(self, session: Session, profile_id: int) -> None:
        self._drop_unused(session, profile_id)
        session.commit()

    def live(self, session: Session, profile_id: int) -> Invite | None:
        invite = session.exec(
            select(Invite).where(col(Invite.profile_id) == profile_id).where(col(Invite.used_at).is_(None))
        ).first()
        return invite if invite and _aware(invite.expires_at) > self._clock() else None

    def redeem(self, session: Session, code: str) -> int:
        """Marks the invite used and returns its profile id."""
        now = self._clock()
        while self._failures and self._failures[0] <= now - FAILURE_WINDOW:
            self._failures.popleft()
        if len(self._failures) >= MAX_FAILURES:
            raise TooManyInviteFailuresError("too many wrong invite codes, try again in a few minutes")
        invite = session.exec(select(Invite).where(col(Invite.code_hash) == _hash(code))).first() if normalize(code) else None
        if invite is None or invite.used_at is not None or _aware(invite.expires_at) <= now:
            self._failures.append(now)
            raise UnknownInviteError("no such invite (mistyped, expired or already used)")
        invite.used_at = now
        session.add(invite)
        session.commit()
        return invite.profile_id

    def _drop_unused(self, session: Session, profile_id: int) -> None:
        session.exec(delete(Invite).where(col(Invite.profile_id) == profile_id).where(col(Invite.used_at).is_(None)))
