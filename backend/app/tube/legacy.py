"""Tables of removed features that are still kept, so a rollback to the previous release
finds its data. Nothing reads or writes them; only `history.delete_profile_rows` clears a
removed profile's rows.

Next release: add "profilelater" to `core/db.py: REMOVED_TABLES` and delete this file."""

from datetime import datetime

from sqlmodel import Field, SQLModel

from app.tube.models import utcnow


class ProfileLater(SQLModel, table=True):
    """The local "Watch later", removed after 1.4."""

    profile_id: int = Field(primary_key=True)
    video_id: str = Field(primary_key=True)
    title: str
    channel_id: str | None = None
    channel_name: str | None = None
    duration_seconds: int | None = None
    added_at: datetime = Field(default_factory=utcnow, index=True)
