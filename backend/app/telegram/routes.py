"""A profile's Telegram chat (docs/telegram.md). Without TELEGRAM_BOT_TOKEN every route here
answers 404, except `status` (`available: false`). Never 401/403 for Telegram's sake: it not answering is 503 (fail2ban)."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlmodel import Session

from app.auth.deps import current_profile, require_auth, require_owner
from app.auth.profiles import ProfileNotFoundError
from app.container import profile_service, telegram_bot
from app.core.db import get_session
from app.telegram.codes import CODE_TTL_S
from app.telegram.ports import TelegramError
from app.telegram.schemas import TelegramAccountOut, TelegramConnectOut, TelegramStatusOut
from app.telegram.service import TelegramBot, all_links, linked


def _bot() -> TelegramBot:
    if telegram_bot is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Telegram isn't set up on this server")
    return telegram_bot


Bot = Annotated[TelegramBot, Depends(_bot)]

router = APIRouter(tags=["telegram"], dependencies=[Depends(require_auth)])


@router.get("/api/telegram/status", response_model=TelegramStatusOut)
def telegram_status(session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """Whether this profile has a chat connected (available: false = the server has no bot)."""
    if telegram_bot is None:
        return TelegramStatusOut(available=False, connected=False)
    row = linked(session, profile)
    return TelegramStatusOut(available=True, connected=row is not None, linked_at=row.linked_at if row else None)


@router.post("/api/telegram/connect", response_model=TelegramConnectOut)
async def telegram_connect(bot: Bot, profile: int = Depends(current_profile)):
    """A link that connects a private chat to this profile: once, within 10 minutes."""
    try:
        return TelegramConnectOut(url=await bot.connect_url(profile), expires_in=CODE_TTL_S)
    except TelegramError as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Telegram didn't answer, try again later") from e


@router.post("/api/telegram/disconnect", status_code=status.HTTP_204_NO_CONTENT)
def telegram_disconnect(bot: Bot, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """Links from this profile's chat no longer go to its cars. Idempotent."""
    bot.disconnect(session, profile)


@router.get("/api/telegram/accounts", response_model=list[TelegramAccountOut], dependencies=[Depends(require_owner)])
def telegram_accounts(_: Bot, session: Session = Depends(get_session)):
    """The profiles that have a chat connected (the owner's Members)."""
    return [TelegramAccountOut(profile_id=r.profile_id, linked_at=r.linked_at) for r in all_links(session)]


@router.delete("/api/profiles/{profile_id}/telegram", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_owner)])
def telegram_disconnect_profile(profile_id: int, bot: Bot, session: Session = Depends(get_session)):
    """Disconnect a profile's chat (the owner's only); it connects again itself."""
    try:
        profile_service.get(session, profile_id)
    except ProfileNotFoundError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(e)) from e
    bot.disconnect(session, profile_id)
