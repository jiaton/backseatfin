"""Send to car: the phone sends, the car shows it (service.py)."""

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlmodel import Session

from app.auth.deps import current_profile, require_auth
from app.container import inbox, links, tube_history
from app.core.db import get_session
from app.inbox.links import YOUTUBE
from app.inbox.models import ProfileInbox
from app.inbox.ports import LinkCard, LinkError, LinkRefusedError
from app.inbox.schemas import InboxItemOut, InboxOut, InboxVideoOut, LinkRefusedDetail, LinkRefusedOut, SendIn
from app.inbox.service import cursor_of
from app.tube.ports import TubeUnavailableError
from app.tube.urls import video_thumbnail
from app.tube.views import BLOCKED, http_error

router = APIRouter(prefix="/api/inbox", tags=["inbox"], dependencies=[Depends(require_auth)])

# The car's long poll: well under nginx's default proxy_read_timeout (60 s).
WAIT_S = 25.0
REFUSED = {status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": LinkRefusedOut}, **BLOCKED}


def _position(session: Session, profile: int, source: str, video_id: str, part: int | None) -> float | None:
    if source == YOUTUBE:
        return tube_history.resume_position(session, profile, video_id)
    return links.resume_position(session, profile, source, video_id, part)


def _item(session: Session, profile: int, row: ProfileInbox) -> InboxItemOut:
    thumbnail = row.thumbnail_url or (video_thumbnail(row.video_id) if row.source == YOUTUBE else None)
    video = InboxVideoOut(
        source=row.source, id=row.video_id, part=row.part, part_count=row.part_count, title=row.title, channel_id=row.channel_id,
        channel_name=row.channel_name, duration_seconds=row.duration_seconds, thumbnail_url=thumbnail,
        position_seconds=_position(session, profile, row.source, row.video_id, row.part),
    )
    return InboxItemOut(video=video, sent_at=row.sent_at, dismissed=row.dismissed_at is not None)


def _out(session: Session, profile: int, rows: list[ProfileInbox], cursor: int) -> InboxOut:
    return InboxOut(items=[_item(session, profile, r) for r in rows], cursor=cursor)


async def _card(text: str) -> LinkCard:
    try:
        return await links.resolve(text)
    except LinkError as e:
        own = {"source": e.source, "code": e.code} if isinstance(e, LinkRefusedError) else {}
        detail = LinkRefusedDetail(reason=e.reason, message=str(e), **own)
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail.model_dump(exclude_none=True)) from e
    except TubeUnavailableError as e:
        raise http_error(e) from e


@router.post("/resolve", response_model=InboxVideoOut, responses=REFUSED)
async def resolve(body: SendIn, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """The video a link or shared text points at, to show before sending. 422 says why there
    is none. (A POST: shared text stays out of access logs.)"""
    c = await _card(body.url)
    return InboxVideoOut(
        source=c.source, id=c.id, part=c.part, part_count=c.part_count, title=c.title, channel_id=c.channel_id,
        channel_name=c.channel, duration_seconds=c.duration_seconds, thumbnail_url=c.thumbnail_url,
        view_count=c.view_count, published_at=c.published_at, is_live=c.is_live,
        position_seconds=_position(session, profile, c.source, c.id, c.part),
    )


@router.post("/send", response_model=InboxItemOut, responses=REFUSED)
async def send(body: SendIn, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """Send a video to this profile's cars. 422 with the reason when there is none in it."""
    return _item(session, profile, inbox.send(session, profile, await _card(body.url)))


@router.get("", response_model=InboxOut)
def list_inbox(session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """The newest videos sent from a phone (the "From your phone" row), newest first."""
    rows = list(inbox.items(session, profile))
    return _out(session, profile, rows, cursor_of(rows[0].sent_at) if rows else 0)


@router.get("/wait", response_model=InboxOut)
async def wait_inbox(
    after: int = Query(0, ge=0, description="The cursor of the newest item the car has"),
    session: Session = Depends(get_session), profile: int = Depends(current_profile),
):
    """Long poll (up to 25 s): what's newer than `after`, as soon as there is any; empty
    `items` (and the same cursor) when nothing came."""
    rows = await inbox.wait(session, profile, after, WAIT_S)
    return _out(session, profile, rows, max([after, *(cursor_of(r.sent_at) for r in rows)]))


@router.post("/{video_id}/dismiss", status_code=status.HTTP_204_NO_CONTENT)
def dismiss(video_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """The banner's ×: not shown as a banner again (the row keeps it). Idempotent."""
    inbox.dismiss(session, profile, video_id)
