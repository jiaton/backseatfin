"""What turns a link into a video for "Send to car": YouTube's resolver (tube/links.py) and
the extensions' (ExtensionContext.add_link_resolver)."""

import re
from collections.abc import Callable, Mapping
from datetime import datetime
from typing import Protocol

from pydantic import BaseModel, ConfigDict, Field
from sqlmodel import Session


# An extension's source: the `id` of its entry in `sources` (the app half).
SOURCE_PATTERN = r"^[a-z][a-z0-9_-]*$"
# (session, profile id, card id, part) → where this profile stopped, in seconds, or None.
ResumePoint = Callable[[Session, int, str, int | None], float | None]


class LinkCard(BaseModel):
    """The video behind a link: what the phone shows before sending and the car shows after."""

    model_config = ConfigDict(frozen=True)

    # The source it plays through; an extension's is the `id` of its entry in `sources`.
    source: str = Field(pattern=SOURCE_PATTERN)
    # It's in URLs and, with the profile, the inbox's key.
    id: str = Field(pattern=r"^[A-Za-z0-9_-][A-Za-z0-9._~:-]{0,99}$")
    title: str
    # A part or episode number within the video, for sources that have them.
    part: int | None = Field(None, ge=0)
    # How many parts there are: "Part 7 / 12".
    part_count: int | None = Field(None, ge=1)
    channel: str | None = None
    channel_id: str | None = None
    duration_seconds: int | None = Field(None, ge=0)
    # Shown through the image proxy: its host has to be registered (core/image_hosts.py).
    thumbnail_url: str | None = None
    # For the phone's preview only: they'd be out of date in the inbox.
    view_count: int | None = Field(None, ge=0)
    published_at: datetime | None = None
    is_live: bool = False


class LinkResolver(Protocol):
    async def resolve(self, url: str) -> LinkCard | None:
        """The video a link points at, None when it isn't this source's. May make requests
        (a short link's redirect). NotAVideoError: this source's, but not a video.
        LinkRefusedError: a video that can't be sent, for a reason of the source's own."""
        ...


class YouTubePort(LinkResolver, Protocol):
    """YouTube's half of the inbox (tube/links.py)."""

    def resume_position(self, session: Session, profile_id: int, video_id: str) -> float | None: ...

    def thumbnail(self, video_id: str) -> str:
        """For a sent video that was stored without one."""
        ...


class LinkError(Exception):
    """Nothing to send. `reason` is for the app's wording, the message for people and logs."""

    reason: str


class NoLinkError(LinkError):
    reason = "no_link"

    def __init__(self) -> None:
        super().__init__("no video link in that")


class NotAVideoError(LinkError):
    reason = "not_video"

    def __init__(self, kind: str | None = None) -> None:
        super().__init__("only a video can be sent to the car" + (f", not a {kind}" if kind else ""))


class LinkRefusedError(LinkError):
    """A source's own reason, by its `code`. The message is in English; `words` says the same in
    other languages ({"zh": "…"}), for the Telegram bot's answer and for the phone's Send page,
    where the app half's words for the code come first (`inbox.refusal`)."""

    reason = "refused"

    def __init__(
        self, source: str, code: str, message: str = "this can't be sent to the car", words: Mapping[str, str] | None = None,
    ) -> None:
        if not re.fullmatch(SOURCE_PATTERN, source) or not re.fullmatch(r"[a-z][a-z0-9_]*", code):
            raise ValueError("a refusal needs its source's id and a code like members_only")
        if any(not re.fullmatch(r"[a-z]{2,3}", lang) or not text for lang, text in (words or {}).items()):
            raise ValueError("a refusal's words go by language, like zh")
        super().__init__(message)
        self.source = source
        self.code = code
        self.words = dict(words or {})

    def text(self, language: str | None) -> str:
        """In this language ("zh-hans" → "zh"), else in English."""
        return self.words.get((language or "").lower().split("-")[0], str(self))


class LookupFailedError(LinkError):
    reason = "failed"

    def __init__(self) -> None:
        super().__init__("the link couldn't be looked up, try again")
