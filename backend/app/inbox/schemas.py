from typing import Literal

from pydantic import BaseModel, Field

from app.core.types import UtcDatetime


class SendIn(BaseModel):
    url: str = Field(
        min_length=1, max_length=2000,
        description="A video link, or shared text with one in it (title, text and link together)",
    )


class InboxVideoOut(BaseModel):
    source: str = Field(description='"youtube", or an extension\'s source')
    id: str
    part: int | None = Field(None, description="A part or episode number within the video")
    title: str
    channel_id: str | None = None
    channel_name: str | None = None
    duration_seconds: int | None = None
    thumbnail_url: str | None = Field(None, description="Through /api/tube/image")
    view_count: int | None = Field(None, description="From /resolve only, like published_at and is_live")
    published_at: UtcDatetime | None = None
    is_live: bool = False
    position_seconds: float | None = Field(None, description="Where it was stopped (YouTube only)")


class InboxItemOut(BaseModel):
    video: InboxVideoOut
    sent_at: UtcDatetime
    dismissed: bool = Field(description="The car's banner was closed (×); the row still shows it")


class InboxOut(BaseModel):
    items: list[InboxItemOut] = Field(description="Newest first (all of them, or only the newer ones from /wait)")
    cursor: int = Field(description="The newest item's position (0: none yet): pass it as `after` to /wait")


class LinkRefusedDetail(BaseModel):
    reason: Literal["no_link", "not_video", "failed"]
    message: str


class LinkRefusedOut(BaseModel):
    detail: LinkRefusedDetail
