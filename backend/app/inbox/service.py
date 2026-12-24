"""Send to car: a phone sends a video (links.py) to its profile; the profile's cars show it
(a banner, and the "From your phone" row on home).

The car long-polls (`wait`): it returns at once when the profile has something newer
than the car's cursor, otherwise when something arrives, or empty after the timeout.
Waiters are woken through one asyncio.Event per profile, made on the running loop when
first awaited (never at import), and while waiting no database connection is held.
In memory, for one server process (uvicorn runs one worker)."""

import asyncio
from collections.abc import Sequence
from datetime import datetime, timezone

from sqlmodel import Session, col, delete, select

from app.inbox.models import ProfileInbox, utcnow
from app.inbox.ports import LinkCard

INBOX_SIZE = 10
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def cursor_of(sent_at: datetime) -> int:
    """Microseconds since the epoch, exact (no float): the car's long-poll cursor."""
    aware = sent_at if sent_at.tzinfo else sent_at.replace(tzinfo=timezone.utc)
    delta = aware - _EPOCH
    return (delta.days * 86400 + delta.seconds) * 1_000_000 + delta.microseconds


class Inbox:
    def __init__(self) -> None:
        self._events: dict[int, tuple[asyncio.AbstractEventLoop, asyncio.Event]] = {}

    def items(self, session: Session, profile_id: int) -> Sequence[ProfileInbox]:
        """The newest INBOX_SIZE, newest first."""
        return session.exec(
            select(ProfileInbox).where(col(ProfileInbox.profile_id) == profile_id)
            .order_by(col(ProfileInbox.sent_at).desc()).limit(INBOX_SIZE)
        ).all()

    def send(self, session: Session, profile_id: int, card: LinkCard) -> ProfileInbox:
        """Sending a video again, or another part of it, brings it back to the top (and its
        banner back)."""
        row = session.get(ProfileInbox, (profile_id, card.id)) or ProfileInbox(
            profile_id=profile_id, video_id=card.id, title=card.title,
        )
        row.title = card.title
        row.source = card.source
        row.part = card.part
        row.part_count = card.part_count
        row.channel_id = card.channel_id
        row.channel_name = card.channel
        row.thumbnail_url = card.thumbnail_url
        row.duration_seconds = card.duration_seconds
        row.sent_at = utcnow()
        row.dismissed_at = None
        session.add(row)
        session.commit()
        stale = session.exec(
            select(ProfileInbox).where(col(ProfileInbox.profile_id) == profile_id)
            .order_by(col(ProfileInbox.sent_at).desc()).offset(INBOX_SIZE)
        ).all()
        for old in stale:
            session.delete(old)
        session.commit()
        session.refresh(row)
        self._wake(profile_id)
        return row

    def dismiss(self, session: Session, profile_id: int, video_id: str) -> None:
        row = session.get(ProfileInbox, (profile_id, video_id))
        if row is not None and row.dismissed_at is None:
            row.dismissed_at = utcnow()
            session.add(row)
            session.commit()

    def forget(self, session: Session, profile_id: int) -> None:
        """A removed profile's."""
        session.exec(delete(ProfileInbox).where(col(ProfileInbox.profile_id) == profile_id))
        session.commit()

    def newer(self, session: Session, profile_id: int, after: int) -> list[ProfileInbox]:
        return [r for r in self.items(session, profile_id) if cursor_of(r.sent_at) > after]

    async def wait(self, session: Session, profile_id: int, after: int, timeout_s: float) -> list[ProfileInbox]:
        """What's newer than `after` for the profile, waiting up to `timeout_s` for it.
        The session's connection goes back to the pool for the wait (`close()`; the
        session reconnects for the read after)."""
        event = self._event(profile_id)  # before reading, so a send in between still wakes us
        found = self.newer(session, profile_id, after)
        if found:
            return found
        session.close()
        try:
            await asyncio.wait_for(event.wait(), timeout_s)
        except TimeoutError:
            return []
        return self.newer(session, profile_id, after)

    def _event(self, profile_id: int) -> asyncio.Event:
        loop = asyncio.get_running_loop()
        held = self._events.get(profile_id)
        if held is None or held[0] is not loop or held[1].is_set():
            held = (loop, asyncio.Event())
            self._events[profile_id] = held
        return held[1]

    def _wake(self, profile_id: int) -> None:
        held = self._events.pop(profile_id, None)
        if held is not None:
            held[1].set()
