"""The inbox's old addresses, /api/tube/send and /api/tube/inbox…: a car left open runs the
JavaScript it loaded, for days. Kept for one release after 1.7.x (remove them after that).

That JavaScript only knows YouTube, so the others are left out here. The cursor still counts
them: a wait that ends with nothing to show has to move on, or it would end at once forever."""

from fastapi import APIRouter, Depends, Query, status
from sqlmodel import Session

from app.auth.deps import current_profile, require_auth
from app.core.db import get_session
from app.inbox import routes as inbox_routes
from app.inbox.links import YOUTUBE
from app.inbox.schemas import InboxItemOut, InboxOut, SendIn

router = APIRouter(prefix="/api/tube", dependencies=[Depends(require_auth)], include_in_schema=False)


def _youtube_only(out: InboxOut) -> InboxOut:
    return InboxOut(items=[i for i in out.items if i.video.source == YOUTUBE], cursor=out.cursor)


@router.post("/send", response_model=InboxItemOut)
async def send(body: SendIn, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    return await inbox_routes.send(body, session, profile)


@router.get("/inbox", response_model=InboxOut)
def list_inbox(session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    return _youtube_only(inbox_routes.list_inbox(session, profile))


@router.get("/inbox/wait", response_model=InboxOut)
async def wait_inbox(
    after: int = Query(0, ge=0), session: Session = Depends(get_session), profile: int = Depends(current_profile),
):
    return _youtube_only(await inbox_routes.wait_inbox(after, session, profile))


@router.post("/inbox/{video_id}/dismiss", status_code=status.HTTP_204_NO_CONTENT)
def dismiss(video_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    inbox_routes.dismiss(video_id, session, profile)
