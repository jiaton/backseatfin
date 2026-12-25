"""Links sent to the server's own Telegram bot go to the car, like the phone's Send page.

A profile connects one private chat: Settings hands out a one-time code in a t.me link, and
Telegram sends it back as "/start <code>" when the person taps Start. From then on the first
supported link in each message goes to that profile's inbox."""

import asyncio
import logging
import re
from collections.abc import Callable, Sequence
from datetime import timedelta
from itertools import groupby

from sqlmodel import Session, col, delete, or_, select

from app.core.types import as_utc
from app.failure import place
from app.inbox.links import Links, find_urls
from app.inbox.models import utcnow
from app.inbox.ports import LinkCard, LinkError, LinkRefusedError, LookupFailedError, NoLinkError, NotAVideoError
from app.inbox.service import Inbox
from app.telegram.codes import CODE_TTL_S, LinkCodes
from app.telegram.limits import ChatLimit
from app.telegram.models import TelegramLink
from app.telegram.ports import Message, TelegramError, TelegramPort, Update
from app.telegram.texts import say
from app.tube.ports import TubeBlockedError, TubeUnavailableError

log = logging.getLogger(__name__)

# "/start <code>", also as "/start@the_bot <code>".
_COMMAND = re.compile(r"/([a-z]+)(?:@\w+)?(?:\s+(\S+))?", re.IGNORECASE)
# A link that hangs is given up after this. The next poll waits for the whole batch, so one chat's
# hanging links can hold everyone's next messages, for up to 10 (limits.py) times this. Accepted:
# only a connected chat's links are looked up, and those are the household's own.
LOOK_UP_S = 30.0


def linked(session: Session, profile_id: int) -> TelegramLink | None:
    return session.get(TelegramLink, profile_id)


def all_links(session: Session) -> Sequence[TelegramLink]:
    return session.exec(select(TelegramLink)).all()


def unlink(session: Session, profile_id: int) -> None:
    """Also for a removed profile, whether or not there is a bot now."""
    session.exec(delete(TelegramLink).where(col(TelegramLink.profile_id) == profile_id))
    session.commit()


class TelegramBot:
    def __init__(
        self, port: TelegramPort, links: Links, inbox: Inbox, session_factory: Callable[[], Session],
        profile_name: Callable[[Session, int], str | None], codes: LinkCodes | None = None, limit: ChatLimit | None = None,
    ) -> None:
        self._port = port
        self._links = links
        self._inbox = inbox
        self._session_factory = session_factory
        self._profile_name = profile_name
        self._codes = codes or LinkCodes()
        self._limit = limit or ChatLimit()
        self._username: str | None = None

    async def connect_url(self, profile_id: int) -> str:
        """The t.me link that connects the chat it's opened in. TelegramError: no answer."""
        if self._username is None:
            self._username = await self._port.username()
        return f"https://t.me/{self._username}?start={self._codes.issue(profile_id)}"

    def disconnect(self, session: Session, profile_id: int) -> None:
        self._codes.drop(profile_id)
        unlink(session, profile_id)

    async def handle(self, updates: Sequence[Update]) -> None:
        """Each chat's messages in turn, the chats side by side. One that fails is logged and
        skipped. After a stop halfway all of them come again: sending a video twice only puts it
        back on top. Accepted: "/stop" and then "/start <code>" in one such batch ends disconnected,
        as the code was used the first time."""
        messages = sorted((u.message for u in updates if u.message), key=lambda m: m.chat_id)  # stable: a chat's stay in order
        await asyncio.gather(*(self._chat(list(own)) for _, own in groupby(messages, key=lambda m: m.chat_id)))

    async def _chat(self, messages: list[Message]) -> None:
        for m in messages:
            try:
                if not self._limit.take(m.chat_id):
                    if self._limit.tell(m.chat_id):
                        await self._port.send(m.chat_id, say(m.language, "too_many"))
                    continue
                await self._port.send(m.chat_id, await self._answer(m))
            except TelegramError as e:  # e.g. the bot was blocked meanwhile
                log.warning("telegram: a reply wasn't sent: %s", e)
            except Exception as e:
                log.error("telegram: a message wasn't handled: %s", place(e))

    async def _answer(self, m: Message) -> str:
        command = _COMMAND.match(m.text)
        name = command[1].lower() if command else None
        if command and name == "start" and command[2]:
            return self._link(m, command[2])
        with self._session_factory() as session:
            row = self._row(session, m.chat_id)
            if row is None:
                return say(m.language, "not_linked")
            profile_id = row.profile_id
            if name == "stop":
                unlink(session, profile_id)
                log.info("telegram: profile %s disconnected", profile_id)
                return say(m.language, "unlinked")
        # Without a link nothing is looked up: "information" would do for a YouTube id.
        if command or not find_urls(m.text):
            return say(m.language, "help")
        return await self._send(m, profile_id)

    @staticmethod
    def _row(session: Session, chat_id: int) -> TelegramLink | None:
        return session.exec(select(TelegramLink).where(col(TelegramLink.chat_id) == chat_id)).first()

    def _link(self, m: Message, code: str) -> str:
        profile_id = self._codes.take(code)
        with self._session_factory() as session:
            name = self._profile_name(session, profile_id) if profile_id is not None else None
            if profile_id is None or name is None:
                return self._again(session, m)
            session.exec(delete(TelegramLink).where(
                or_(col(TelegramLink.profile_id) == profile_id, col(TelegramLink.chat_id) == m.chat_id)
            ))
            session.add(TelegramLink(profile_id=profile_id, chat_id=m.chat_id, user_id=m.user_id))
            session.commit()
        log.info("telegram: profile %s connected", profile_id)
        return say(m.language, "linked", name=name)

    def _again(self, session: Session, m: Message) -> str:
        """A code that doesn't work. Most likely the one this chat has just used, when Start was
        tapped twice or the message came again after a restart, which forgets the codes: the
        link itself says so, for as long as a code lives."""
        row = self._row(session, m.chat_id)
        if row is not None and utcnow() - as_utc(row.linked_at) < timedelta(seconds=CODE_TTL_S):
            if name := self._profile_name(session, row.profile_id):
                return say(m.language, "linked", name=name)
        return say(m.language, "bad_code")

    async def _send(self, m: Message, profile_id: int) -> str:
        try:
            card = await self._look_up(m.text)
        except NoLinkError:
            return say(m.language, "no_link")
        except NotAVideoError:
            return say(m.language, "not_video")
        except LinkRefusedError as e:
            return say(m.language, "refused", message=e.text(m.language))
        except TubeBlockedError:
            return say(m.language, "blocked")
        except TubeUnavailableError as e:
            return say(m.language, "failed", message=str(e))
        except (LinkError, TimeoutError):
            return say(m.language, "look_up_failed")
        except Exception as e:
            log.error("telegram: a link wasn't looked up: %s", place(e))
            return say(m.language, "look_up_failed")
        with self._session_factory() as session:
            # Read again: it may have been disconnected, or its profile removed, meanwhile.
            row = self._row(session, m.chat_id)
            if row is None or row.profile_id != profile_id:
                return say(m.language, "not_linked")
            self._inbox.send(session, profile_id, card)
        return say(m.language, "sent", title=card.title)

    async def _look_up(self, text: str) -> LinkCard:
        """Links.resolve, with an end to the waiting only: a viewer may be waiting for the same
        load (tube/cache.py), and stopping it would fail theirs too."""
        load = asyncio.create_task(self._links.resolve(text))
        load.add_done_callback(lambda t: t.cancelled() or t.exception())  # seen, even when nobody waits any more
        try:
            return await asyncio.wait_for(asyncio.shield(load), LOOK_UP_S)
        except asyncio.CancelledError:
            if load.cancelled():  # the load was stopped, not us: this must not end the loop
                raise LookupFailedError() from None
            raise
