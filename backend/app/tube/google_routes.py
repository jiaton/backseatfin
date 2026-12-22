"""A profile's Google account, and listing and editing its own YouTube playlists
(docs/google.md).

Without the four GOOGLE_* settings every route here answers 404, except `status`
(`available: false`) and a video's `removals` (an empty list). Nothing here answers
401/403 for Google's sake: Google's refusals are 409 / 503 with a reason (fail2ban)."""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import RedirectResponse
from sqlmodel import Session

from app.auth.deps import current_profile, require_auth, require_owner
from app.auth.profiles import ProfileNotFoundError
from app.container import (
    disconnect_google, google_playlists, google_service, playlist_batches, playlist_library, playlist_removals, profile_service,
)
from app.core.db import get_session
from app.tube.google_reads import visible_title
from app.tube.google_batches import PlaylistBatches
from app.tube.google_removals import NotFollowingPlaylistError, PlaylistRemovals, RemovalNotFoundError
from app.tube.google_schemas import GoogleAccountStateOut, GoogleConnectOut, GoogleErrorOut, GooglePlaylistOut, GoogleStatusOut
from app.tube.google_service import TRY_LATER, ConnectError, GoogleActionError, GoogleService
from app.tube.models import GoogleAccount, Playlist, PlaylistFollow, PlaylistRemoval
from app.tube.schemas import (
    TubeBatchOut, TubeBatchProgressOut, TubeFollowedPlaylistOut, TubeRemovalOut, TubeRemoveAfterPlayIn, TubeRemoveItemsIn,
)
from app.tube.urls import PLAYLIST_ID, VIDEO_ID
from app.tube.views import playlist_card, playlist_needs

log = logging.getLogger(__name__)

router = APIRouter(tags=["google"])
GOOGLE_ERRORS: dict[int | str, dict] = {409: {"model": GoogleErrorOut}, 503: {"model": GoogleErrorOut}}


def _google() -> GoogleService:
    if google_service is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Google accounts aren't set up on this server")
    return google_service


def _removals() -> PlaylistRemovals:
    _google()
    assert playlist_removals is not None
    return playlist_removals


def _batches() -> PlaylistBatches:
    _google()
    assert playlist_batches is not None
    return playlist_batches


Google = Annotated[GoogleService, Depends(_google)]
Removals = Annotated[PlaylistRemovals, Depends(_removals)]
Batches = Annotated[PlaylistBatches, Depends(_batches)]


def google_http_error(e: GoogleActionError) -> HTTPException:
    code = status.HTTP_503_SERVICE_UNAVAILABLE if e.reason in TRY_LATER else status.HTTP_409_CONFLICT
    return HTTPException(code, {"reason": e.reason, "message": str(e)})


def _status(row: GoogleAccount | None) -> GoogleStatusOut:
    if row is None:
        return GoogleStatusOut(available=True, connected=False)
    return GoogleStatusOut(
        available=True, connected=True, channel_title=row.channel_title or None, needs_reconnect=row.needs_reconnect,
        connected_at=row.connected_at,
    )


def _check_id(pattern, value: str, what: str) -> str:
    if not pattern.match(value):
        raise HTTPException(422, f"not a YouTube {what} id")
    return value


def removal_out(session: Session, r: PlaylistRemoval) -> TubeRemovalOut:
    playlist = session.get(Playlist, r.playlist_id)
    assert r.id is not None
    return TubeRemovalOut(
        id=r.id, playlist_id=r.playlist_id, playlist_title=visible_title(session, playlist, r.profile_id) if playlist else None, video_id=r.video_id,
        auto=r.auto, state=r.state,  # type: ignore[arg-type]
        last_error=r.last_error, created_at=r.created_at,
    )


# --- the account ------------------------------------------------------------------------


@router.get("/api/google/status", response_model=GoogleStatusOut, dependencies=[Depends(require_auth)])
def google_status(session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """This profile's Google account (available: false = the server has none set up)."""
    if google_service is None:
        return GoogleStatusOut(available=False, connected=False)
    return _status(google_service.account(session, profile))


@router.post("/api/google/connect", response_model=GoogleConnectOut, dependencies=[Depends(require_auth)])
def google_connect(google: Google, profile: int = Depends(current_profile)):
    """Google's consent page for this profile (valid 10 minutes, once)."""
    return GoogleConnectOut(url=google.start_connect(profile))


@router.get("/api/google/callback", response_class=RedirectResponse, status_code=status.HTTP_302_FOUND)
async def google_callback(
    google: Google, session: Session = Depends(get_session),
    code: str | None = Query(None, max_length=2000), state: str | None = Query(None, max_length=200),
    error: str | None = Query(None, max_length=200),
):
    """Where Google sends the browser back (GOOGLE_REDIRECT_URI). No sign-in needed: the
    state is the credential. Always a redirect to /settings?google=connected|failed|denied,
    never 401/403 (a stale tab or a stranger can't get anyone banned)."""
    if error:
        google.drop_state(state)
        return RedirectResponse("/settings?google=denied", status.HTTP_302_FOUND)
    try:
        await google.finish_connect(session, code, state)
    except ConnectError:
        return RedirectResponse("/settings?google=failed", status.HTTP_302_FOUND)
    return RedirectResponse("/settings?google=connected", status.HTTP_302_FOUND)


@router.post("/api/google/disconnect", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_auth)])
async def google_disconnect(google: Google, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """Revoke this profile's Google account at Google and forget it."""
    await disconnect_google(session, profile)


@router.get("/api/google/accounts", response_model=list[GoogleAccountStateOut], dependencies=[Depends(require_owner)])
def google_accounts(google: Google, session: Session = Depends(get_session)):
    """Every profile's Google account (Members; the owner's only)."""
    rows = {a.profile_id: a for a in google.accounts(session)}
    return [
        GoogleAccountStateOut(profile_id=p.id, **_status(rows.get(p.id)).model_dump())
        for p in profile_service.list(session) if p.id is not None
    ]


@router.delete("/api/profiles/{profile_id}/google", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_owner)])
async def google_disconnect_profile(profile_id: int, google: Google, session: Session = Depends(get_session)):
    """Disconnect a profile's Google account (the owner's only); it connects again itself."""
    try:
        profile_service.get(session, profile_id)
    except ProfileNotFoundError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(e)) from e
    await disconnect_google(session, profile_id)


# --- the profile's own playlists ------------------------------------------------------------


@router.get("/api/google/playlists", response_model=list[GooglePlaylistOut], responses=GOOGLE_ERRORS, dependencies=[Depends(require_auth)])
async def own_playlists(google: Google, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """The account's own playlists, private ones too: the followed ones first, then in
    YouTube's order (409 not_connected / reconnect)."""
    assert google_playlists is not None
    try:
        playlists = await google_playlists.mine(session, profile)
    except GoogleActionError as e:
        raise google_http_error(e) from e
    following = {p.playlist_id for p in playlist_library.followed(session, profile)}
    switches = playlist_library.remove_after_play(session, profile)
    return [
        GooglePlaylistOut(
            playlist_id=p.id, title=p.title, privacy=p.privacy, item_count=p.item_count, thumbnail_url=p.thumbnail_url,
            following=p.id in following, remove_after_play=p.id in switches,
        )
        for p in sorted(playlists, key=lambda p: p.id not in following)
    ]


@router.put(
    "/api/tube/playlists/{playlist_id}/remove-after-play", response_model=TubeFollowedPlaylistOut,
    responses=GOOGLE_ERRORS, dependencies=[Depends(require_auth)],
)
async def set_remove_after_play(
    playlist_id: str, body: TubeRemoveAfterPlayIn, removals: Removals,
    session: Session = Depends(get_session), profile: int = Depends(current_profile),
):
    """Remove videos from this followed playlist on YouTube once watched. Turning it on
    checks the account owns it (409 not_owned / not_connected / reconnect)."""
    _check_id(PLAYLIST_ID, playlist_id, "playlist")
    try:
        follow = await removals.set_remove_after_play(session, profile, playlist_id, body.enabled)
    except NotFollowingPlaylistError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not following that playlist") from e
    except GoogleActionError as e:
        raise google_http_error(e) from e
    return followed_out(session, profile, follow, owned=True if follow.remove_after_play else None)


def followed_out(session: Session, profile_id: int, follow: PlaylistFollow, owned: bool | None) -> TubeFollowedPlaylistOut:
    playlist = session.get(Playlist, follow.playlist_id)
    assert playlist is not None
    items = playlist_library.shelf(session, profile_id, follow.playlist_id, 1)
    if owned is None:
        owned = bool(google_service and google_service.cached_owned(profile_id, follow.playlist_id))
    card = playlist_card(session, profile_id, playlist, items[0].video_id if items else None)
    return TubeFollowedPlaylistOut(
        **card.model_dump(), owned=owned, remove_after_play=owned and follow.remove_after_play,
        needs_google=playlist_needs(session, profile_id, playlist),
    )


@router.delete(
    "/api/tube/playlists/{playlist_id}/items/{video_id}", response_model=TubeRemovalOut, responses=GOOGLE_ERRORS,
    dependencies=[Depends(require_auth)],
)
async def remove_from_playlist(
    playlist_id: str, video_id: str, removals: Removals,
    session: Session = Depends(get_session), profile: int = Depends(current_profile),
):
    """Remove the video from the profile's own playlist on YouTube, now (permanent there:
    undo with POST /api/tube/removals/{id}/undo). On an error nothing changed."""
    _check_id(PLAYLIST_ID, playlist_id, "playlist")
    _check_id(VIDEO_ID, video_id, "video")
    try:
        removal = await removals.remove_now(session, profile, playlist_id, video_id)
    except GoogleActionError as e:
        raise google_http_error(e) from e
    return removal_out(session, removal)


@router.post(
    "/api/tube/playlists/{playlist_id}/items/remove", response_model=TubeBatchOut, responses=GOOGLE_ERRORS,
    dependencies=[Depends(require_auth)],
)
async def remove_several(
    playlist_id: str, body: TubeRemoveItemsIn, batches: Batches,
    session: Session = Depends(get_session), profile: int = Depends(current_profile),
):
    """Remove up to 50 videos from the profile's own playlist on YouTube, one after the
    other (half a second each); it goes on when the browser leaves. A video that fails is
    skipped; the quota running out ends it. 409/503: nothing was removed."""
    _check_id(PLAYLIST_ID, playlist_id, "playlist")
    try:
        return await batches.remove(session, profile, playlist_id, body.video_ids)
    except GoogleActionError as e:
        raise google_http_error(e) from e


@router.get(
    "/api/tube/playlists/{playlist_id}/batch", response_model=TubeBatchProgressOut | None, dependencies=[Depends(require_auth)],
)
async def batch_progress(playlist_id: str, batches: Batches, profile: int = Depends(current_profile)):
    """How far the removal (or its undo) running on this playlist is; null: none."""
    return batches.progress(profile, playlist_id)


@router.post(
    "/api/tube/removals/batches/{batch_id}/undo", response_model=TubeBatchOut, responses=GOOGLE_ERRORS,
    dependencies=[Depends(require_auth)],
)
async def undo_batch(
    batch_id: str, batches: Batches, session: Session = Depends(get_session), profile: int = Depends(current_profile),
):
    """Put the videos removed together back where they were. The quota running out ends
    it; what's left can be undone later (409/503: nothing came back)."""
    try:
        return await batches.undo(session, profile, batch_id)
    except RemovalNotFoundError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such batch") from e
    except GoogleActionError as e:
        raise google_http_error(e) from e


@router.post(
    "/api/tube/removals/{removal_id}/undo", response_model=TubeRemovalOut, responses=GOOGLE_ERRORS,
    dependencies=[Depends(require_auth)],
)
async def undo_removal(
    removal_id: int, removals: Removals, session: Session = Depends(get_session), profile: int = Depends(current_profile),
):
    """Put a removed video back into its playlist, at the position it had (by hand or
    after watching). Undoing twice is no error."""
    try:
        removal = await removals.undo(session, profile, removal_id)
    except RemovalNotFoundError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such removal") from e
    except GoogleActionError as e:
        raise google_http_error(e) from e
    return removal_out(session, removal)


@router.get("/api/tube/videos/{video_id}/removals", response_model=list[TubeRemovalOut], dependencies=[Depends(require_auth)])
def video_removals(video_id: str, session: Session = Depends(get_session), profile: int = Depends(current_profile)):
    """This video's removals from the profile's playlists in the last 6 hours, newest
    first (not undone ones). The player asks at the end, after its last progress report,
    to say "Removed from <playlist>" with Undo. Empty when Google isn't set up."""
    if playlist_removals is None:
        return []
    return [removal_out(session, r) for r in playlist_removals.recent(session, profile, video_id)]
