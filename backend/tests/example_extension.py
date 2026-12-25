"""The made-up extension of docs/extensions.md ("Example Videos"), as an installed package
would have it."""

import re

from fastapi import APIRouter, Depends
from sqlmodel import Field, Session, SQLModel, col, delete, select

from app.auth.deps import current_profile
from app.core.db import get_session
from app.extensions import ExtensionContext
from app.inbox.ports import LinkCard, LinkRefusedError
from app.stream.ports import OutputFormat, ResolvedInput, StreamRequest, StreamSpec, Viewer

router = APIRouter(prefix="/example", tags=["example"])


class ExampleWatched(SQLModel, table=True):
    profile_id: int = Field(primary_key=True)
    video_id: str = Field(primary_key=True)
    position_seconds: float = 0


@router.post("/videos/{video_id}/watched")
def watched(video_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)) -> list[str]:
    session.merge(ExampleWatched(profile_id=profile, video_id=video_id))
    session.commit()
    return list(session.exec(select(ExampleWatched.video_id).where(ExampleWatched.profile_id == profile)))


class ExampleResolver:
    async def resolve(self, source_id: str, request: StreamRequest, viewer: Viewer, output: OutputFormat) -> ResolvedInput:
        return ResolvedInput(StreamSpec(
            input_url=f"https://media.example.com/{source_id}.mp4", output=output, start_seconds=request.start_seconds,
            paced=request.paced, input_headers={"Referer": "https://example.com/"},
        ))


class ExampleLinks:
    """https://videos.example.com/watch/<id>, or …?part=<n> for one part of it.
    …/members/<id> is for the site's members only."""

    async def resolve(self, url: str) -> LinkCard | None:
        if url.startswith("https://videos.example.com/members/"):
            raise LinkRefusedError(
                "example", "members_only", "That video is for members of example.com.",
                words={"zh": "这个视频仅限 example.com 会员观看。"},
            )
        found = re.fullmatch(r"https://videos\.example\.com/watch/([a-z0-9]+)(?:\?part=(\d+))?", url)
        if found is None:
            return None
        video, part = found.groups()
        # The prefix: 11 letters and digits alone could be a YouTube id.
        return LinkCard(
            source="example", id=f"example:{video}", part=int(part) if part else None,
            part_count=12 if part else None, title=f"Example {video}",
            channel="Example Channel", duration_seconds=600, thumbnail_url=f"https://img.example.com/{video}.jpg",
        )


def resume_point(session: Session, profile_id: int, card_id: str, part: int | None) -> float | None:
    row = session.get(ExampleWatched, (profile_id, card_id.removeprefix("example:")))
    return row.position_seconds if row else None


async def refresh(session: Session) -> None:
    pass


async def forget(session: Session, profile_id: int) -> None:
    session.exec(delete(ExampleWatched).where(col(ExampleWatched.profile_id) == profile_id))


def register(ctx: ExtensionContext) -> None:
    ctx.include_router(router)
    ctx.add_resolver("example", ExampleResolver())
    ctx.add_link_resolver(ExampleLinks())
    ctx.add_resume_point("example", resume_point)
    ctx.add_image_hosts("img.example.com")
    ctx.add_refresh_step("new videos", refresh)
    ctx.on_profile_removed(forget)
