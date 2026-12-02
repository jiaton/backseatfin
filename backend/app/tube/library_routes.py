"""A profile's own YouTube library: home, history, watch later, following."""

import asyncio

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlmodel import Session

from app.auth.deps import current_profile, require_auth
from app.container import google_service, playlist_library, playlist_removals, recommender, tube_history, tube_library, tube_service
from app.core.db import get_session
from app.tube.library import NotFollowingError
from app.tube.ports import TubeUnavailableError
from app.tube.schemas import TubeChannelCardOut, TubeFollowedPlaylistOut, TubeFollowingOut, TubeHomeOut, TubePlaylistCardOut, TubePlaylistShelfOut, TubeVideoCardOut
from app.tube.service import InvalidIdError
from app.tube.views import PLAY_LIST, cards, channel_card, http_error, playlist_card, stored

router = APIRouter(prefix="/api/tube", tags=["tube"], dependencies=[Depends(require_auth)])

# Rows on the home screen stay short (about two rows of four on the car's screen); the
# title of a playlist row leads to all of it.
HOME_ROW = 8
CONTINUE_ROW = 6
FEED_ROW = 12
# Re-reading followed playlists on open is worth a short wait, not a long one.
PLAYLIST_REFRESH_WAIT_S = 4.0


@router.get("/home", response_model=TubeHomeOut)
async def home(session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    # async: prefetch and recommendations start tasks on the event loop.
    try:
        await asyncio.wait_for(playlist_library.refresh_stale_playlists(session, profile), PLAYLIST_REFRESH_WAIT_S)
    except TimeoutError:
        pass  # what we have; the rest arrives next time
    continuing = tube_history.continue_watching(session, profile, CONTINUE_ROW)
    feed = tube_library.feed(session, profile, FEED_ROW)
    later = tube_history.later(session, profile)[:HOME_ROW]
    if continuing:
        tube_service.prefetch(continuing[0].video_id)  # the likeliest next Play
    shelves = []
    for p in playlist_library.followed(session, profile):
        items = playlist_library.items(session, p.playlist_id, HOME_ROW)
        shelves.append(TubePlaylistShelfOut(
            playlist=playlist_card(p, items[0].video_id if items else None), videos=[stored(session, profile, i) for i in items],
        ))
    # Recommendations are cached for a while: never repeat what another row shows now.
    shown = {r.video_id for r in [*continuing, *feed, *later]} | {v.id for shelf in shelves for v in shelf.videos}
    recommended = [c for c in await recommender.recommendations(session, profile) if c.id not in shown][:FEED_ROW]
    return TubeHomeOut(
        continue_watching=[stored(session, profile, w) for w in continuing],
        playlists=shelves,
        feed=[stored(session, profile, f) for f in feed],
        recommended=cards(session, profile, recommended),
        later=[stored(session, profile, v) for v in later],
    )


@router.get("/next", response_model=TubeVideoCardOut | None)
async def next_video(
    play_list: str = Query(alias="list", max_length=80), after: str = Query(max_length=20),
    session: Session = Depends(get_session), profile: int = Depends(current_profile),
):
    """The video after `after` in that list (null at its end)."""
    m = PLAY_LIST.match(play_list)
    if m is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "unknown list")
    kind, playlist_id, later = m.groups()
    seen = None  # a shelf's order (newest first)
    if later:
        order = [stored(session, profile, v) for v in tube_history.later(session, profile)]
    elif kind == "shelf":
        items = playlist_library.shelf(session, profile, playlist_id, 500)
        order, seen = [stored(session, profile, i) for i in items], [i.seen_at for i in items]
    else:
        try:
            order = cards(session, profile, (await tube_service.playlist(playlist_id)).videos)
        except (InvalidIdError, TubeUnavailableError) as e:
            raise http_error(e) from e
    ids = [v.id for v in order]
    if after in ids:
        start: int | None = ids.index(after) + 1
    elif playlist_id and playlist_removals is not None:
        # Taken out of the playlist meanwhile (its switch removes a video once it counts
        # as watched, before the end): go on from where it was.
        start = playlist_removals.continue_at(session, profile, playlist_id, after, seen, len(order))
    else:
        start = None
    if start is None:
        return None
    return next((v for v in order[start:] if not v.is_live), None)


@router.get("/following", response_model=TubeFollowingOut)
async def following(session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    playlists = playlist_library.followed(session, profile)
    # Which are the profile's own (its Google account's; cached 30 min, one call for all).
    owned = await google_service.owned(session, profile, [p.playlist_id for p in playlists]) if google_service else set()
    switches = playlist_library.remove_after_play(session, profile)
    return TubeFollowingOut(
        channels=[channel_card(c) for c in tube_library.followed(session, profile)],
        playlists=[
            TubeFollowedPlaylistOut(
                **playlist_card(p).model_dump(), owned=p.playlist_id in owned,
                remove_after_play=p.playlist_id in owned and p.playlist_id in switches,
            )
            for p in playlists
        ],
    )


@router.get("/history", response_model=list[TubeVideoCardOut])
def history(session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    return [stored(session, profile, w) for w in tube_history.history(session, profile)]


@router.delete("/history/{video_id}", status_code=status.HTTP_204_NO_CONTENT)
def forget(video_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    tube_history.forget(session, profile, video_id)


@router.post("/history/{video_id}/hide", status_code=status.HTTP_204_NO_CONTENT)
def hide_from_continue(video_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """Take a video off "continue watching" (it stays in the history) until it's played
    again. Idempotent; an unknown video is no error."""
    tube_history.hide(session, profile, video_id)


@router.put("/later/{video_id}", status_code=status.HTTP_204_NO_CONTENT)
async def add_later(video_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    try:
        details = await tube_service.video(video_id)
    except (InvalidIdError, TubeUnavailableError) as e:
        raise http_error(e) from e
    tube_history.add_later(session, profile, details.card)


@router.delete("/later/{video_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_later(video_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    tube_history.remove_later(session, profile, video_id)


@router.put("/channels/{channel_id}/follow", response_model=TubeChannelCardOut)
async def follow_channel(channel_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    try:
        row = await tube_library.follow(session, profile, channel_id)
    except (InvalidIdError, TubeUnavailableError) as e:
        raise http_error(e) from e
    recommender.invalidate(profile)
    return channel_card(row)


@router.delete("/channels/{channel_id}/follow", status_code=status.HTTP_204_NO_CONTENT)
def unfollow_channel(channel_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    try:
        tube_library.unfollow(session, profile, channel_id)
    except NotFollowingError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not following that channel") from e
    recommender.invalidate(profile)


@router.put("/playlists/{playlist_id}/follow", response_model=TubePlaylistCardOut)
async def follow_playlist(playlist_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    try:
        row = await playlist_library.follow(session, profile, playlist_id)
    except (InvalidIdError, TubeUnavailableError) as e:
        raise http_error(e) from e
    recommender.invalidate(profile)
    items = playlist_library.items(session, playlist_id, 1)
    return playlist_card(row, items[0].video_id if items else None)


@router.delete("/playlists/{playlist_id}/follow", status_code=status.HTTP_204_NO_CONTENT)
def unfollow_playlist(playlist_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    try:
        playlist_library.unfollow(session, profile, playlist_id)
    except NotFollowingError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not following that playlist") from e
