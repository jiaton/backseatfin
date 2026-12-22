from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.core.types import UtcDatetime
from app.tube.google_reads import NeedsGoogle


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
    title: str | None = Field(description="null: a followed private playlist whose name was dropped until Google can read it again")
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


class TubeBlockedDetail(BaseModel):
    reason: Literal["youtube_blocked"]
    message: str


class TubeBlockedOut(BaseModel):
    """503: YouTube's bot check stopped the server; it usually lets it through again
    within a minute. Never 401/403 (fail2ban), nor 404: the video is there."""

    detail: TubeBlockedDetail


class TubeVideoOut(BaseModel):
    video: TubeVideoCardOut
    description: str
    chapters: list[TubeChapterOut]
    captions: list[TubeCaptionTrackOut]
    finished: bool
    following: bool
    list_owned: bool = Field(
        False, description="The `list` asked with (playlist:<id> / shelf:<id>) is a playlist the profile's Google account "
        "owns: offer \"Remove from playlist\"",
    )
    list_remove_after_play: bool = Field(
        False, description="That playlist removes a video by itself once it's watched (the profile's switch is on)",
    )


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


class _NeedsGoogle(BaseModel):
    needs_google: NeedsGoogle | None = Field(
        None, description="A private playlist that can't be read now. connect: Google isn't connected; reconnect: Google "
        "refused the sign-in; not_in_account: the connected account doesn't have it (another account's, or deleted)",
    )


class TubePlaylistShelfOut(_NeedsGoogle):
    """A followed playlist's newest videos (newest added first). With `needs_google` set,
    show it even when it has no videos."""

    playlist: TubePlaylistCardOut
    is_private: bool = Field(False, description="A private playlist, read with a Google account")
    videos: list[TubeVideoCardOut]


class TubeHomeOut(BaseModel):
    continue_watching: list[TubeVideoCardOut]
    playlists: list[TubePlaylistShelfOut]
    feed: list[TubeVideoCardOut]
    recommended: list[TubeVideoCardOut]


class TubeFollowedPlaylistOut(TubePlaylistCardOut, _NeedsGoogle):
    owned: bool = Field(False, description="The profile's connected Google account owns it (false: not connected, or someone else's)")
    remove_after_play: bool = Field(False, description="Videos are removed from it on YouTube once watched (only when owned)")


class TubeFollowingOut(BaseModel):
    channels: list[TubeChannelCardOut]
    playlists: list[TubeFollowedPlaylistOut]


class TubeRemoveAfterPlayIn(BaseModel):
    enabled: bool


class TubeRemovalOut(BaseModel):
    """A video taken out of one of the profile's own playlists on YouTube."""

    id: int = Field(description="For POST /api/tube/removals/{id}/undo")
    playlist_id: str
    playlist_title: str | None
    video_id: str
    auto: bool = Field(description="Removed because it was watched (the playlist's switch), not by hand")
    state: Literal["pending", "done", "failed", "undone"] = Field(
        description="pending: queued (retried, or waiting for a new quota day); done: gone on YouTube; failed: given up "
        "(it's still in the playlist); undone: put back",
    )
    last_error: str | None = Field(description="Why the last try failed: reconnect, quota, not_owned, unavailable…")
    created_at: UtcDatetime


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
