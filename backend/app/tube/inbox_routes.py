"""Send to car: the phone sends, the car shows it (inbox.py)."""

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlmodel import Session

from app.auth.deps import current_profile, require_auth
from app.container import inbox, tube_service
from app.core.db import get_session
from app.tube.inbox import cursor_of
from app.tube.models import ProfileInbox
from app.tube.ports import TubeUnavailableError
from app.tube.schemas import TubeInboxItemOut, TubeInboxOut, TubeSendIn
from app.tube.service import InvalidIdError
from app.tube.urls import find_link
from app.tube.views import BLOCKED, http_error, stored

router = APIRouter(prefix="/api/tube", tags=["tube"], dependencies=[Depends(require_auth)])

# The car's long poll: well under nginx's default proxy_read_timeout (60 s).
WAIT_S = 25.0


def _item(session: Session, profile: int, row: ProfileInbox) -> TubeInboxItemOut:
    return TubeInboxItemOut(video=stored(session, profile, row), sent_at=row.sent_at, dismissed=row.dismissed_at is not None)


def _out(session: Session, profile: int, rows: list[ProfileInbox], cursor: int) -> TubeInboxOut:
    return TubeInboxOut(items=[_item(session, profile, r) for r in rows], cursor=cursor)


@router.post("/send", response_model=TubeInboxItemOut, responses=BLOCKED)
async def send(body: TubeSendIn, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """Send a YouTube video to this profile's cars. A channel or playlist link, or text
    without a YouTube link, is 422 with the reason."""
    found = find_link(body.url)
    if found is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "no YouTube link in that")
    kind, video_id = found
    if kind != "video":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"only a video can be sent to the car, not a {kind}")
    try:
        details = await tube_service.video(video_id)
    except (InvalidIdError, TubeUnavailableError) as e:
        raise http_error(e) from e
    return _item(session, profile, inbox.send(session, profile, details.card))


@router.get("/inbox", response_model=TubeInboxOut)
def list_inbox(session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """The newest videos sent from a phone (the "From your phone" row), newest first."""
    rows = list(inbox.items(session, profile))
    return _out(session, profile, rows, cursor_of(rows[0].sent_at) if rows else 0)


@router.get("/inbox/wait", response_model=TubeInboxOut)
async def wait_inbox(
    after: int = Query(0, ge=0, description="The cursor of the newest item the car has"),
    session: Session = Depends(get_session), profile: int = Depends(current_profile),
):
    """Long poll (up to 25 s): what's newer than `after`, as soon as there is any; empty
    `items` (and the same cursor) when nothing came."""
    rows = await inbox.wait(session, profile, after, WAIT_S)
    return _out(session, profile, rows, max([after, *(cursor_of(r.sent_at) for r in rows)]))


@router.post("/inbox/{video_id}/dismiss", status_code=status.HTTP_204_NO_CONTENT)
def dismiss(video_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """The banner's ×: not shown as a banner again (the row keeps it). Idempotent."""
    inbox.dismiss(session, profile, video_id)
