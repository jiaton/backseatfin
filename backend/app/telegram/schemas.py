from pydantic import BaseModel, Field

from app.core.types import UtcDatetime


class TelegramStatusOut(BaseModel):
    available: bool = Field(description="The server has a bot")
    connected: bool
    linked_at: UtcDatetime | None = None


class TelegramConnectOut(BaseModel):
    url: str = Field(description="https://t.me/<bot>?start=<code>: connects the chat it's opened in, once")
    expires_in: int = Field(description="Seconds the code works for")


class TelegramAccountOut(BaseModel):
    profile_id: int
    linked_at: UtcDatetime
