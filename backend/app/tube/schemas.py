from pydantic import BaseModel, ConfigDict, Field

from app.core.types import UtcDatetime


class _Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class TubeVideoCardOut(_Out):
    id: str
    title: str
    channel_id: str | None = None
    channel_name: str | None = None
    duration_seconds: int | None = None
    view_count: int | None = None
    published_at: UtcDatetime | None = None
    thumbnail_url: str | None = None
    is_live: bool = False
    # From the local history, when this video was played before.
    position_seconds: float | None = None


class TubeChannelCardOut(_Out):
    id: str
    name: str
    handle: str | None = None
    avatar_url: str | None = None
    subscriber_count: int | None = None


class TubePlaylistCardOut(_Out):
    id: str
    title: str
    channel_name: str | None = None
    video_count: int | None = None
    thumbnail_url: str | None = None


class TubeSearchOut(BaseModel):
    videos: list[TubeVideoCardOut]
    channels: list[TubeChannelCardOut]
    playlists: list[TubePlaylistCardOut]


class TubeLinkOut(BaseModel):
    kind: str = Field(description='"video", "channel" or "playlist"')
    id: str


class TubeChapterOut(_Out):
    start_seconds: float
    title: str


class TubeCaptionTrackOut(_Out):
    id: str
    label: str
    lang: str
    auto: bool = Field(description="YouTube's automatic captions (or their translation)")


class TubeCueOut(_Out):
    start: float
    end: float
    text: str


class TubeVideoOut(BaseModel):
    video: TubeVideoCardOut
    description: str
    chapters: list[TubeChapterOut]
    captions: list[TubeCaptionTrackOut]
    finished: bool
    later: bool
    following: bool


class TubeProgressIn(BaseModel):
    position_seconds: float = Field(ge=0)
    duration_seconds: float | None = Field(default=None, ge=0)


class TubeChannelOut(BaseModel):
    channel: TubeChannelCardOut
    banner_url: str | None
    description: str
    videos: list[TubeVideoCardOut]
    following: bool


class TubePlaylistOut(BaseModel):
    playlist: TubePlaylistCardOut
    videos: list[TubeVideoCardOut]
    following: bool


class TubePlaylistShelfOut(BaseModel):
    """A followed playlist's newest videos (newest added first)."""

    playlist: TubePlaylistCardOut
    videos: list[TubeVideoCardOut]


class TubeHomeOut(BaseModel):
    continue_watching: list[TubeVideoCardOut]
    playlists: list[TubePlaylistShelfOut]
    feed: list[TubeVideoCardOut]
    recommended: list[TubeVideoCardOut]
    later: list[TubeVideoCardOut]


class TubeFollowingOut(BaseModel):
    channels: list[TubeChannelCardOut]
    playlists: list[TubePlaylistCardOut]


class TubeSendIn(BaseModel):
    url: str = Field(
        min_length=1, max_length=2000,
        description="A YouTube video link, or shared text with one in it (YouTube's Share puts title + link in `text`)",
    )


class TubeInboxItemOut(BaseModel):
    video: TubeVideoCardOut
    sent_at: UtcDatetime
    dismissed: bool = Field(description="The car's banner was closed (×); the row still shows it")


class TubeInboxOut(BaseModel):
    items: list[TubeInboxItemOut] = Field(description="Newest first (all of them, or only the newer ones from /inbox/wait)")
    cursor: int = Field(description="The newest item's position (0: none yet): pass it as `after` to /inbox/wait")
