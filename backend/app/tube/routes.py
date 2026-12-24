"""Browsing YouTube: search, links, videos, channels, playlists, images."""

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlmodel import Session

from app.auth.deps import current_profile, require_auth
from app.container import google_service, playlist_library, playlist_removals, recommender, tube_history, tube_library, tube_service
from app.core.db import get_session
from app.tube.formats import h264_sizes
from app.tube.ports import SearchKind, TubeUnavailableError
from app.tube.schemas import (
    TubeCaptionTrackOut, TubeChannelCardOut, TubeChannelOut, TubeCueOut, TubeLinkOut, TubePlaylistCardOut, TubePlaylistOut, TubeProgressIn,
    TubeSearchOut, TubeStreamSizeOut, TubeVideoOut,
)
from app.tube.service import InvalidIdError
from app.tube.urls import parse_link
from app.tube.views import BLOCKED, cards, http_error, list_playlist

router = APIRouter(prefix="/api/tube", tags=["tube"], dependencies=[Depends(require_auth)])


@router.get("/search", response_model=TubeSearchOut, responses=BLOCKED)
async def search(q: str = Query(min_length=1, max_length=200), kind: SearchKind = SearchKind.VIDEOS,
                 session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    try:
        results = await tube_service.search(q, kind)
    except TubeUnavailableError as e:
        raise http_error(e) from e
    recommender.record_search(session, profile, q)
    return TubeSearchOut(
        videos=cards(session, profile, results.videos),
        channels=[TubeChannelCardOut.model_validate(c) for c in results.channels],
        playlists=results.playlists,
    )


@router.get("/link", response_model=TubeLinkOut)
def link(url: str = Query(min_length=1, max_length=500)):
    """What a pasted YouTube link points at."""
    parsed = parse_link(url)
    if parsed is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "not a YouTube video, channel or playlist link")
    return TubeLinkOut(kind=parsed[0], id=parsed[1])


@router.get("/videos/{video_id}", response_model=TubeVideoOut, responses=BLOCKED)
async def video(
    video_id: str, play_list: str | None = Query(None, alias="list", max_length=80),
    session: Session = Depends(get_session), profile: int = Depends(current_profile),
):
    """`list` (as on the player's URL): say whether it's one of the profile's own
    playlists (`list_owned`), for "Remove from playlist"."""
    try:
        details = await tube_service.video(video_id)
    except (InvalidIdError, TubeUnavailableError) as e:
        raise http_error(e) from e
    watched = tube_history.watched(session, profile, video_id)
    playlist_id = list_playlist(play_list)
    list_owned = bool(
        playlist_id and google_service and playlist_id in await google_service.owned(session, profile, [playlist_id])
    )
    return TubeVideoOut(
        video=cards(session, profile, [details.card])[0],
        description=details.description,
        chapters=details.chapters,
        captions=[TubeCaptionTrackOut.model_validate(c) for c in details.captions],
        finished=bool(watched and watched.finished),
        following=bool(details.card.channel_id and tube_library.is_following(session, profile, details.card.channel_id)),
        list_owned=list_owned,
        list_remove_after_play=bool(list_owned and playlist_id in playlist_library.remove_after_play(session, profile)),
        stream_sizes=[TubeStreamSizeOut.model_validate(f) for f in h264_sizes(details.formats)],
    )


@router.get("/videos/{video_id}/captions/{track_id}", response_model=list[TubeCueOut], responses=BLOCKED)
async def captions(video_id: str, track_id: str):
    """A caption track as timed lines (the player draws them over the picture)."""
    try:
        cues = await tube_service.captions(video_id, track_id)
    except (InvalidIdError, TubeUnavailableError) as e:
        raise http_error(e) from e
    return [TubeCueOut.model_validate(c) for c in cues]


@router.post("/videos/{video_id}/progress", status_code=status.HTTP_204_NO_CONTENT, responses=BLOCKED)
async def progress(video_id: str, body: TubeProgressIn, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    try:
        card = await tube_service.card(video_id)
    except (InvalidIdError, TubeUnavailableError) as e:
        raise http_error(e) from e
    if card.is_live:
        return  # nothing to resume in a live stream
    before = tube_history.watched(session, profile, video_id)
    was_finished = bool(before and before.finished)
    row = tube_history.record_progress(session, profile, card, body.position_seconds, body.duration_seconds)
    if before is None:
        recommender.invalidate(profile)
    if row.finished and not was_finished and playlist_removals is not None:
        # Watched to the end: out of the profile's own playlists that remove after play.
        playlist_removals.after_finished(session, profile, video_id)


@router.get("/channels/{channel_id}", response_model=TubeChannelOut, responses=BLOCKED)
async def channel(channel_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    try:
        page = await tube_service.channel(channel_id)
    except (InvalidIdError, TubeUnavailableError) as e:
        raise http_error(e) from e
    return TubeChannelOut(
        channel=TubeChannelCardOut.model_validate(page.channel), banner_url=page.banner_url, description=page.description,
        videos=cards(session, profile, page.videos), following=tube_library.is_following(session, profile, page.channel.id),
    )


@router.get("/playlists/{playlist_id}", response_model=TubePlaylistOut, responses=BLOCKED)
async def playlist(playlist_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    try:
        page = await playlist_library.page(session, profile, playlist_id)
    except (InvalidIdError, TubeUnavailableError) as e:
        raise http_error(e) from e
    # Queued to go (its switch): off the page already, as off home's shelf.
    leaving = playlist_removals.leaving(session, profile, playlist_id) if playlist_removals else set()
    videos = [v for v in page.videos if v.id not in leaving]
    return TubePlaylistOut(
        playlist=TubePlaylistCardOut.model_validate(page.playlist).model_copy(update={"title": page.playlist.title or None}),
        videos=cards(session, profile, videos),
        following=playlist_library.is_following(session, profile, playlist_id),
        owned=bool(google_service and await google_service.owned(session, profile, [playlist_id])),
        finished=list(tube_history.finished_among(session, profile, [v.id for v in videos])),
    )


@router.get("/image", response_class=Response, responses={200: {"content": {"image/jpeg": {}}}})
async def image(u: str = Query(max_length=1000)):
    """A thumbnail or avatar, fetched by the server so the car never contacts the source's
    image host for it. Only hosts a source registered are fetched."""
    try:
        data, content_type = await tube_service.image(u)
    except (InvalidIdError, TubeUnavailableError) as e:
        raise http_error(e) from e
    return Response(data, media_type=content_type, headers={"Cache-Control": "private, max-age=604800, immutable"})
