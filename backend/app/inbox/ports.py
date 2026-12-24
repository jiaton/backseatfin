"""What turns a link into a video for "Send to car": YouTube's resolver (tube/links.py) and
the extensions' (ExtensionContext.add_link_resolver)."""

from datetime import datetime
from typing import Protocol

from pydantic import BaseModel, ConfigDict, Field


class LinkCard(BaseModel):
    """The video behind a link: what the phone shows before sending and the car shows after."""

    model_config = ConfigDict(frozen=True)

    # The source it plays through; an extension's is the `id` of its entry in `sources`.
    source: str = Field(pattern=r"^[a-z][a-z0-9_-]*$")
    # It's in URLs and, with the profile, the inbox's key.
    id: str = Field(pattern=r"^[A-Za-z0-9_-][A-Za-z0-9._~:-]{0,99}$")
    title: str
    # A part or episode number within the video, for sources that have them.
    part: int | None = Field(None, ge=0)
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
        (a short link's redirect). NotAVideoError: this source's, but not a video."""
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


class LookupFailedError(LinkError):
    reason = "failed"

    def __init__(self) -> None:
        super().__init__("the link couldn't be looked up, try again")
