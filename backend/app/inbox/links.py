"""From shared text to a video: YouTube first, then the extensions' link resolvers."""

import asyncio
import logging
import math
import re

from sqlmodel import Session

from app.failure import place
from app.inbox.ports import (
    LinkCard, LinkError, LinkRefusedError, LinkResolver, LookupFailedError, NoLinkError, NotAVideoError, ResumePoint, YouTubePort,
)

log = logging.getLogger(__name__)

YOUTUBE = "youtube"
_YOUTUBE_ID = re.compile(r"[A-Za-z0-9_-]{11}")
# An extension's resolver, for all the links of a text: someone is waiting with the phone.
RESOLVER_TIMEOUT_S = 8
MAX_URLS = 5
# ASCII only: Chinese or Japanese text often follows a link with no space between.
_URL = re.compile(r"https?://[!-~]+", re.IGNORECASE)
_BARE_URL = re.compile(r"[a-z0-9-]+(\.[a-z0-9-]+)+/[!-~]+", re.IGNORECASE)
_AFTER_URL = ".,;:!?'\")]}>"


def find_urls(text: str) -> list[str]:
    """Every link in shared text (at most MAX_URLS), in order; a text that is only a link may
    lack its https://."""
    found = [u.rstrip(_AFTER_URL) for u in _URL.findall(text)]
    if not found and _BARE_URL.fullmatch(text.strip()):
        found = [f"https://{text.strip()}"]
    return list(dict.fromkeys(found))[:MAX_URLS]


def _checked(card: LinkCard | None) -> LinkCard | None:
    """The inbox's key is the id alone, so an extension's may not pass for YouTube's."""
    if card is None:
        return None
    if not isinstance(card, LinkCard):
        raise TypeError("a link resolver answers a LinkCard or None")
    if card.source == YOUTUBE or _YOUTUBE_ID.fullmatch(card.id):
        raise ValueError("an extension's source and ids can't look like YouTube's")
    return card


class Links:
    def __init__(self, youtube: YouTubePort) -> None:
        self._youtube = youtube
        self._others: list[tuple[str, LinkResolver]] = []
        # source → (extension name, lookup)
        self._resume_points: dict[str, tuple[str, ResumePoint]] = {}

    def add(self, name: str, resolver: LinkResolver) -> None:
        """Asked after YouTube's and those added before."""
        self._others.append((name, resolver))

    def has_resume_point(self, source: str) -> bool:
        return source == YOUTUBE or source in self._resume_points

    def add_resume_point(self, name: str, source: str, resume_point: ResumePoint) -> None:
        self._resume_points[source] = (name, resume_point)

    def resume_position(self, session: Session, profile_id: int, source: str, video_id: str, part: int | None) -> float | None:
        """Where the profile stopped in a video, asked anew each time. An extension's that
        fails only means playing from the start: the inbox is still shown."""
        if source == YOUTUBE:
            return self._youtube.resume_position(session, profile_id, video_id)
        if source not in self._resume_points:
            return None
        name, resume_point = self._resume_points[source]
        try:
            at = resume_point(session, profile_id, video_id, part)
            return float(at) if at is not None and math.isfinite(at) and at > 0 else None
        except Exception as e:
            session.rollback()
            log.error("resume point of the extension %s skipped: %s", name, place(e))
            return None

    def thumbnail(self, source: str, video_id: str) -> str | None:
        """For a video stored without one: only YouTube's address follows from the id."""
        return self._youtube.thumbnail(video_id) if source == YOUTUBE else None

    async def resolve(self, text: str) -> LinkCard:
        """The first video that a link in the text points at. A LinkError says why there is
        none; YouTube's own refusals (private, bot check) come through as they are."""
        urls = find_urls(text)
        refusal: LinkError | None = None
        for url in urls or [text.strip()]:  # YouTube's takes a bare video id too
            try:
                if card := await self._youtube.resolve(url):
                    return card
            except NotAVideoError as e:
                refusal = refusal or e
        failed = False
        for name, resolver in self._others if urls else []:
            try:
                async with asyncio.timeout(RESOLVER_TIMEOUT_S):
                    for url in urls:
                        try:
                            if card := _checked(await resolver.resolve(url)):
                                return card
                        except (NotAVideoError, LinkRefusedError) as e:
                            refusal = refusal or e
            except Exception as e:
                log.error("link resolver of the extension %s skipped: %s", name, place(e))
                failed = True
        if refusal:
            raise refusal
        raise LookupFailedError() if failed else NoLinkError()
