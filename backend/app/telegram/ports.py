"""What the bot needs of Telegram (adapter.py)."""

from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class Message:
    chat_id: int
    user_id: int
    # The text or caption, then the addresses hidden behind words in it.
    text: str
    # The sender's app language ("en", "zh-hans"), when Telegram says.
    language: str | None = None


@dataclass(frozen=True)
class Update:
    id: int
    # None: nothing for this bot (a group, a channel, a kind of update we don't know).
    message: Message | None = None


class TelegramError(Exception):
    """Telegram refused or didn't answer. The message is ours and safe to log: never an
    address, which would hold the bot's token."""

    def __init__(self, message: str, status: int | None = None, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.retry_after = retry_after


class TelegramPort(Protocol):
    async def username(self) -> str:
        """The bot's, without the @."""
        ...

    async def updates(self, offset: int | None) -> list[Update]:
        """Long poll: what's new from `offset` on, as soon as there is any, else empty after a
        while. Asking with an offset tells Telegram that everything before it was received."""
        ...

    async def send(self, chat_id: int, text: str) -> None: ...
