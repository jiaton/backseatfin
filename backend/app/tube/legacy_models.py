"""The YouTube library's tables from before profiles (0.x–1.0): one household, keyed by
video/channel/playlist id alone. Kept for one release only so `core/migrations.py` can
copy them into the owner's profile; nothing else reads or writes them. Next release:
delete this file and add the five table names to `core/db.py: REMOVED_TABLES`."""

from datetime import datetime

from sqlmodel import Field, SQLModel

from app.tube.models import utcnow


class FollowedChannel(SQLModel, table=True):
    channel_id: str = Field(primary_key=True)
    name: str
    avatar_url: str | None = None
    followed_at: datetime = Field(default_factory=utcnow)
    last_checked_at: datetime | None = None
    last_error: str | None = None


class WatchedVideo(SQLModel, table=True):
    video_id: str = Field(primary_key=True)
    title: str
    channel_id: str | None = None
    channel_name: str | None = None
    duration_seconds: int | None = None
    position_seconds: float = 0
    finished: bool = False
    watched_at: datetime = Field(default_factory=utcnow, index=True)


class LaterVideo(SQLModel, table=True):
    video_id: str = Field(primary_key=True)
    title: str
    channel_id: str | None = None
    channel_name: str | None = None
    duration_seconds: int | None = None
    added_at: datetime = Field(default_factory=utcnow, index=True)


class FollowedPlaylist(SQLModel, table=True):
    playlist_id: str = Field(primary_key=True)
    title: str
    channel_name: str | None = None
    followed_at: datetime = Field(default_factory=utcnow)
    last_checked_at: datetime | None = None
    last_error: str | None = None


class SearchQuery(SQLModel, table=True):
    query: str = Field(primary_key=True)
    count: int = 1
    last_at: datetime = Field(default_factory=utcnow, index=True)


LEGACY_TABLES = ("followedchannel", "watchedvideo", "latervideo", "followedplaylist", "searchquery")
