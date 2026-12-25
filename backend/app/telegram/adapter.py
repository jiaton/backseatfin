"""Telegram's Bot API over HTTP (httpx): the only file that calls it. Telegram wants the
bot's token in the path of every address, so no address may get into a log line or an error:
httpx's own errors are replaced here (their messages and requests hold it), and httpx logs at
WARNING only (main.py)."""

import logging
import re

import httpx

from app.telegram.ports import Message, TelegramError, Update

log = logging.getLogger(__name__)

API = "https://api.telegram.org"
# What BotFather hands out: the bot's number, a colon and the secret.
TOKEN = re.compile(r"\d+:[A-Za-z0-9_-]+")
TIMEOUT_S = 15.0
POLL_S = 50
MAX_TEXT = 4096


class HttpTelegram:
    def __init__(self, token: str, transport: httpx.AsyncBaseTransport | None = None) -> None:
        if not TOKEN.fullmatch(token):
            raise ValueError("not a Telegram bot token")
        self._token = token
        self._transport = transport

    async def username(self) -> str:
        return str((await self._call("getMe", {}))["username"])

    async def updates(self, offset: int | None) -> list[Update]:
        asked = {"timeout": POLL_S, "allowed_updates": ["message"]}
        if offset is not None:
            asked["offset"] = offset
        found = await self._call("getUpdates", asked, TIMEOUT_S + POLL_S)
        return [_update(u) for u in found]

    async def send(self, chat_id: int, text: str) -> None:
        # No parse_mode: a video's title is never read as formatting.
        await self._call("sendMessage", {"chat_id": chat_id, "text": text[:MAX_TEXT], "link_preview_options": {"is_disabled": True}})

    async def _call(self, method: str, params: dict, timeout_s: float = TIMEOUT_S):
        failed = ""
        try:
            async with httpx.AsyncClient(timeout=timeout_s, transport=self._transport) as client:
                r = await client.post(f"{API}/bot{self._token}/{method}", json=params)
            body = r.json()
        except (httpx.HTTPError, ValueError) as e:
            failed = type(e).__name__
        if failed:  # raised out here, so that httpx's error isn't its context either
            raise TelegramError(f"{method}: {failed}")
        if isinstance(body, dict) and body.get("ok") is True:
            return body["result"]
        after = (body.get("parameters") or {}).get("retry_after") if isinstance(body, dict) else None
        raise TelegramError(f"{method}: HTTP {r.status_code}", r.status_code, float(after) if after else None)


def _update(raw: dict) -> Update:
    """One we can't read is an update without a message: it's passed over, not asked for again
    for ever."""
    try:
        return Update(raw["update_id"], _message(raw.get("message")))
    except (KeyError, TypeError, AttributeError) as e:
        log.warning("telegram: an update was skipped: %s", type(e).__name__)
        return Update(raw["update_id"])


def _message(raw: dict | None) -> Message | None:
    if not raw or raw["chat"]["type"] != "private":
        return None
    sender = raw["from"]
    hidden = [e["url"] for e in raw.get("entities") or raw.get("caption_entities") or [] if e["type"] == "text_link"]
    text = "\n".join([raw.get("text") or raw.get("caption") or "", *hidden])
    return Message(chat_id=raw["chat"]["id"], user_id=sender["id"], text=text.strip(), language=sender.get("language_code"))
