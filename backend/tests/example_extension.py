"""The made-up extension of docs/extensions.md ("Example Videos"), as an installed package
would have it."""

from fastapi import APIRouter, Depends
from sqlmodel import Field, Session, SQLModel, col, delete, select

from app.auth.deps import current_profile
from app.core.db import get_session
from app.extensions import ExtensionContext
from app.stream.ports import OutputFormat, ResolvedInput, StreamRequest, StreamSpec, Viewer

router = APIRouter(prefix="/example", tags=["example"])


class ExampleWatched(SQLModel, table=True):
    profile_id: int = Field(primary_key=True)
    video_id: str = Field(primary_key=True)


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


async def refresh(session: Session) -> None:
    pass


async def forget(session: Session, profile_id: int) -> None:
    session.exec(delete(ExampleWatched).where(col(ExampleWatched.profile_id) == profile_id))


def register(ctx: ExtensionContext) -> None:
    ctx.include_router(router)
    ctx.add_resolver("example", ExampleResolver())
    ctx.add_image_hosts("img.example.com")
    ctx.add_refresh_step("new videos", refresh)
    ctx.on_profile_removed(forget)
