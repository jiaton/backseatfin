from datetime import datetime, timezone

from sqlmodel import Field, SQLModel


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class ProfileInbox(SQLModel, table=True):
    """A video sent from a phone to the profile's cars ("Send to car"); newest kept. It holds
    what the car draws, so no source is asked again. The key has no source in it: an
    extension's ids never look like YouTube's (links.py)."""

    profile_id: int = Field(primary_key=True)
    video_id: str = Field(primary_key=True)
    # "youtube", or the source an extension's card named.
    source: str = Field(default="youtube", sa_column_kwargs={"server_default": "youtube"})
    # A part or episode number within the video, for sources that have them.
    part: int | None = None
    # How many parts it has, when the source says.
    part_count: int | None = None
    title: str
    channel_id: str | None = None
    channel_name: str | None = None
    duration_seconds: int | None = None
    # None for the rows from before there were other sources: YouTube's is known by the id.
    thumbnail_url: str | None = None
    sent_at: datetime = Field(default_factory=utcnow, index=True)
    # The car's banner was closed (×); the "From your phone" row still lists it.
    dismissed_at: datetime | None = None
