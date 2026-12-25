"""Background loop: ask Telegram for new messages (a long poll, so nothing of this server is
open to the internet for it) and let the bot answer them."""

import asyncio
import contextlib
import logging
import time
from collections.abc import Awaitable, Callable

from app.failure import place
from app.telegram.ports import TelegramError, TelegramPort
from app.telegram.service import TelegramBot

log = logging.getLogger(__name__)

FIRST_WAIT_S = 2.0
MAX_WAIT_S = 300.0
# What the operator can do about it (docs/telegram.md).
_HINTS = {
    401: "; is TELEGRAM_BOT_TOKEN right?",
    404: "; is TELEGRAM_BOT_TOKEN right?",
    409: "; another program reads this bot's messages, or it has a webhook",
}


class TelegramLoop:
    def __init__(
        self, port: TelegramPort, bot: TelegramBot, sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._port = port
        self._bot = bot
        self._sleep = sleep
        self._clock = clock
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name="telegram")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task

    async def _run(self) -> None:
        offset: int | None = None
        failures = 0
        while True:
            asked_at = self._clock()
            try:
                updates = await self._port.updates(offset)
            except Exception as e:
                failures += 1
                if failures == 1:  # once, not at every try
                    why = f"{e}{_HINTS.get(e.status or 0, '')}" if isinstance(e, TelegramError) else place(e)
                    log.warning("telegram: no messages for now, trying again: %s", why)
                wait = min(FIRST_WAIT_S * 2 ** min(failures - 1, 10), MAX_WAIT_S)
                await self._sleep(max(wait, getattr(e, "retry_after", None) or 0))
                continue
            if failures:
                log.info("telegram: working again")
                failures = 0
            if updates:
                try:
                    await self._bot.handle(updates)  # skips a message that fails by itself
                except Exception as e:
                    log.error("telegram: messages skipped: %s", place(e))
                # Only now, which tells Telegram at the next poll that they're done with: when the
                # server stops before, they come again.
                offset = max(u.id for u in updates) + 1
            elif self._clock() - asked_at < 1:  # not a long poll's answer: don't spin
                await self._sleep(1)
