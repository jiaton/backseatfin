"""What BackseatFin remembers about YouTube, all local.

Shared (fetched once, whoever follows): a channel's or playlist's refresh state
(`Channel`, `Playlist`), recent uploads of followed channels (`FeedVideo`) and the videos
of followed playlists (`PlaylistItem`). Per profile: who follows what (`ChannelFollow`,
`PlaylistFollow`), history with resume positions (`ProfileWatched`), searches
(`ProfileSearch`) and videos sent from a phone (`ProfileInbox`)."""

from datetime import datetime, timezone
from enum import Enum

from sqlmodel import AutoString, Field, SQLModel


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Channel(SQLModel, table=True):
    """A channel at least one profile follows, and when its feed was last read."""

    channel_id: str = Field(primary_key=True)
    name: str
    avatar_url: str | None = None
    last_checked_at: datetime | None = None
    last_error: str | None = None


class ChannelFollow(SQLModel, table=True):
    profile_id: int = Field(primary_key=True)
    channel_id: str = Field(primary_key=True, index=True)
    followed_at: datetime = Field(default_factory=utcnow)


class FeedVideo(SQLModel, table=True):
    """A recent upload of a followed channel (kept while anyone follows the channel)."""

    video_id: str = Field(primary_key=True)
    channel_id: str = Field(index=True)
    channel_name: str | None = None
    title: str
    # None until YouTube's feed has said (see library.refresh_channel).
    published_at: datetime | None = Field(default=None, index=True)
    # When we first saw it: orders videos whose publish date isn't known yet.
    seen_at: datetime = Field(default_factory=utcnow)
    duration_seconds: int | None = None
    view_count: int | None = None


class ReadVia(str, Enum):
    """How a followed playlist is read. Stored as its text, so more ways can come."""

    ANONYMOUS = "anonymous"  # yt-dlp: public and unlisted ones
    GOOGLE = "google"  # the Data API with its owner's account: private ones


class Playlist(SQLModel, table=True):
    """A YouTube playlist at least one profile follows: add a video to it on the phone,
    and it's in the car."""

    playlist_id: str = Field(primary_key=True)
    # "": a private one's, dropped with its items (google_reads).
    title: str
    channel_name: str | None = None
    last_checked_at: datetime | None = None
    last_error: str | None = None
    # The server default is for the previous release (a rollback), which doesn't know the column.
    read_via: ReadVia = Field(
        default=ReadVia.ANONYMOUS, sa_type=AutoString, sa_column_kwargs={"server_default": ReadVia.ANONYMOUS.value},
    )
    # ReadVia.GOOGLE: the profile whose account reads it.
    reader_profile_id: int | None = None
    # The last read that worked (last_checked_at: the last try).
    last_read_at: datetime | None = None


class PlaylistFollow(SQLModel, table=True):
    profile_id: int = Field(primary_key=True)
    playlist_id: str = Field(primary_key=True, index=True)
    followed_at: datetime = Field(default_factory=utcnow)
    # Remove a video from the playlist on YouTube once this profile has watched it to
    # the end (only a playlist the profile's Google account owns; google_service.py).
    remove_after_play: bool = False


class PlaylistItem(SQLModel, table=True):
    playlist_id: str = Field(primary_key=True)
    video_id: str = Field(primary_key=True)
    title: str
    channel_id: str | None = None
    channel_name: str | None = None
    duration_seconds: int | None = None
    # When it first showed up in the playlist (as far as we know): newest first on home.
    seen_at: datetime = Field(default_factory=utcnow, index=True)


class ProfileWatched(SQLModel, table=True):
    """Playback history and the resume position."""

    profile_id: int = Field(primary_key=True)
    video_id: str = Field(primary_key=True)
    title: str
    channel_id: str | None = None
    channel_name: str | None = None
    duration_seconds: int | None = None
    position_seconds: float = 0
    finished: bool = False
    watched_at: datetime = Field(default_factory=utcnow, index=True)
    # Taken off "continue watching" by hand; cleared by the next progress report.
    hidden_at: datetime | None = None


class ProfileSearch(SQLModel, table=True):
    """What was searched (for recommendations), lower-cased."""

    profile_id: int = Field(primary_key=True)
    query: str = Field(primary_key=True)
    count: int = 1
    last_at: datetime = Field(default_factory=utcnow, index=True)


class ProfileInbox(SQLModel, table=True):
    """A video sent from a phone to the profile's cars ("Send to car"); newest kept."""

    profile_id: int = Field(primary_key=True)
    video_id: str = Field(primary_key=True)
    title: str
    channel_id: str | None = None
    channel_name: str | None = None
    duration_seconds: int | None = None
    sent_at: datetime = Field(default_factory=utcnow, index=True)
    # The car's banner was closed (×); the "From your phone" row still lists it.
    dismissed_at: datetime | None = None


class GoogleAccount(SQLModel, table=True):
    """A profile's Google account, connected to edit its own YouTube playlists and read
    its private ones (the official Data API with OAuth; docs/google.md). The refresh token is stored encrypted
    (AES-GCM, GOOGLE_TOKEN_KEY); access tokens live in memory only."""

    profile_id: int = Field(primary_key=True)
    channel_id: str
    # Data from YouTube's API: re-read or dropped ("") within 30 days (google_titles).
    channel_title: str
    title_read_at: datetime | None = None  # None: at connected_at
    refresh_token_enc: str
    scopes: str
    connected_at: datetime = Field(default_factory=utcnow)
    # Google refused the refresh token (revoked, password changed): connect again.
    needs_reconnect: bool = False
    last_error: str | None = None


class PlaylistRemoval(SQLModel, table=True):
    """A video taken out of one of the profile's own playlists on YouTube: after
    watching it (`auto`) or by hand. A queue (survives restarts and quota days) and
    the record an Undo puts it back from (same position)."""

    id: int | None = Field(default=None, primary_key=True)
    profile_id: int = Field(index=True)
    playlist_id: str
    video_id: str = Field(index=True)
    auto: bool = False
    # Removed together with others (google_batches): one Undo for all of them.
    batch_id: str | None = None
    # pending → done | failed; undone after an Undo.
    state: str = Field(default="pending", index=True)
    tries: int = 0
    last_error: str | None = None
    # Not before this (a quota day ends at midnight Pacific time).
    next_try_at: datetime | None = None
    created_at: datetime = Field(default_factory=utcnow, index=True)
    done_at: datetime | None = None
    # From YouTube, when it was removed: Undo inserts it at the same position.
    playlist_item_id: str | None = None
    position: int | None = None
    # The local playlist row it was (put back by Undo, or when the removal fails).
    title: str | None = None
    channel_id: str | None = None
    channel_name: str | None = None
    duration_seconds: int | None = None
    seen_at: datetime | None = None


# Rows that belong to one profile (removed with it). A GoogleAccount is revoked at
# Google before (container.remove_profile); this only makes sure the row goes.
PER_PROFILE = (
    ChannelFollow, PlaylistFollow, ProfileWatched, ProfileSearch, ProfileInbox, PlaylistRemoval, GoogleAccount,
)
