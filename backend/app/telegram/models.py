from datetime import datetime

from sqlmodel import Field, SQLModel

from app.inbox.models import utcnow


class TelegramLink(SQLModel, table=True):
    """The private Telegram chat whose links go to a profile's cars: one per profile, and a
    chat belongs to one profile. Nothing of the messages is kept."""

    profile_id: int = Field(primary_key=True)
    # Telegram's ids don't fit 32 bits (SQLite's INTEGER holds 64).
    chat_id: int = Field(unique=True)
    user_id: int
    linked_at: datetime = Field(default_factory=utcnow)
