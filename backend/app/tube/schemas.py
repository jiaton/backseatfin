from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from app.core.types import UtcDatetime
from app.tube.google_batches import MAX_BATCH, Action, ItemStatus
from app.tube.google_reads import NeedsGoogle
from app.tube.google_service import Reason
from app.tube.urls import VIDEO_ID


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


class TubeStreamSizeOut(_Out):
    width: int
    height: int
    kbps: float | None = Field(None, description="YouTube's stated video bitrate for this size")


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
    stream_sizes: list[TubeStreamSizeOut] = Field(
        default=[], description="The H.264 sizes a stream picks from (smallest first; empty: none, so it's transcoded). "
        "A quality level gets the smallest whose short side is within the level and that covers the display box, else "
        "the largest within the level",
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
    owned: bool = Field(False, description="The profile's connected Google account owns it: videos can be removed from it")
    finished: list[str] = Field(default=[], description="Ids of `videos` this profile has watched to the end, most recently watched first")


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


class TubeRemoveItemsIn(BaseModel):
    video_ids: list[Annotated[str, StringConstraints(pattern=VIDEO_ID.pattern)]] = Field(min_length=1, max_length=MAX_BATCH)

    @field_validator("video_ids")
    @classmethod
    def _once_each(cls, ids: list[str]) -> list[str]:
        if len(set(ids)) != len(ids):
            raise ValueError("a video is listed twice")
        return ids


class TubeBatchItemOut(_Out):
    video_id: str
    status: ItemStatus = Field(
        description="removed / restored: done; already_gone: it wasn't in the playlist any more, or is being removed "
        "already (Undo doesn't bring it back); failed: see `reason`, nothing changed; not_tried: the batch stopped before it",
    )
    reason: Reason | None = Field(None, description="Why it failed")


class TubeBatchOut(_Out):
    """Several videos removed from one of the profile's own playlists, or put back."""

    batch_id: str = Field(description="For POST /api/tube/removals/batches/{id}/undo")
    playlist_id: str
    results: list[TubeBatchItemOut]
    stopped: Reason | None = Field(None, description="Why it ended before the last video (quota…): the rest is not_tried")


class TubeBatchProgressOut(_Out):
    action: Action
    done: int
    total: int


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
