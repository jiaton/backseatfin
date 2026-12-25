import asyncio
import contextlib
import logging
import re
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.auth.profile_routes import router as profiles_router
from app.auth.routes import router as auth_router
from sqlmodel import Session

from app.auth import setup_codes
from app.container import extension_host, feed_refresh_loop, subtitle_cache, telegram_loop, transcoder
from app.core.config import settings
from app.core.db import engine, init_db
from app.emby.routes import router as emby_router
from app.extensions import load_extensions
from app.inbox.routes import router as inbox_router
from app.stream.routes import router as stream_router
from app.telegram.routes import router as telegram_router
from app.tube.google_routes import router as google_router
from app.tube.inbox_routes import router as tube_inbox_router
from app.tube.library_routes import router as tube_library_router
from app.tube.routes import router as tube_router
from app.tube.ytdlp_version import log_versions

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("backseatfin")
# httpx logs every request at INFO: YouTube's signed media URLs, with this server's address, and
# Telegram's, with the bot's token.
logging.getLogger("httpx").setLevel(logging.WARNING)


class _HidePairingIds(logging.Filter):
    """The access log without credentials in addresses: the pairing id a car polls with
    (it collects the car's sign-in), /api/auth/pairings/<id> → /api/auth/pairings/…, and
    Google's code and state on /api/google/callback?… → /api/google/callback?…"""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str):
            record.args = (*args[:2], hide_credentials(args[2]), *args[3:])
        return True


def hide_pairing_id(path: str) -> str:
    return re.sub(r"(/pairings/)(?!approve\b)[^/?]+", r"\1…", path)


def hide_credentials(path: str) -> str:
    return re.sub(r"(/google/callback\?).*", r"\1…", hide_pairing_id(path))


logging.getLogger("uvicorn.access").addFilter(_HidePairingIds())


def _first_start_code() -> None:
    """No device signed in yet: print a one-time code to sign in the first phone with
    (the one credential that is ever logged: it works once, for 24 h)."""
    with Session(engine) as session:
        if setup_codes.has_devices(session):
            return
        code = setup_codes.issue(session, setup_codes.FIRST_START_TTL)
    log.info("No device signed in yet. Setup code: %s (works once, for 24 hours). Open BackseatFin on "
             "your phone and choose \"Sign in with a setup code\". A new one: docker compose exec backend "
             "backseatfin-code", code)


def _warn_two_token_keys() -> None:
    if settings.token_keys_differ:
        log.warning("TOKEN_KEY and GOOGLE_TOKEN_KEY are both set, to different keys: TOKEN_KEY is used, and what "
                    "was stored under GOOGLE_TOKEN_KEY can't be read (docs/google.md)")


@asynccontextmanager
async def lifespan(app: FastAPI):
    log_versions()
    _warn_two_token_keys()
    init_db()
    _first_start_code()
    subtitle_cache.prune()
    feed_refresh_loop.start()
    if telegram_loop is not None:
        telegram_loop.start()
    # Not left to the loop's first round, which refreshes every feed first.
    warm_up = asyncio.create_task(transcoder.warm_up(), name="load-ffmpeg")
    yield
    warm_up.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await warm_up
    if telegram_loop is not None:
        await telegram_loop.stop()
    await feed_refresh_loop.stop()


app = FastAPI(title="BackseatFin", lifespan=lifespan)
app.include_router(auth_router)
app.include_router(profiles_router)
app.include_router(stream_router)
app.include_router(tube_router)
app.include_router(tube_library_router)
app.include_router(inbox_router)
app.include_router(tube_inbox_router)  # its old addresses
app.include_router(emby_router)
app.include_router(google_router)
app.include_router(telegram_router)


@app.get("/health")
def health():
    return {"status": "ok"}


# Last: the app's own routes win. Before init_db, which creates the extensions' tables too.
load_extensions(app, extension_host)
