"""Profiles and invites: the owner's alone (a friend's valid device gets 404 here, see
deps.require_owner). Redeeming an invite is in routes.py (/api/auth/invites/redeem)."""

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlmodel import Session

from app.auth.deps import require_owner
from app.auth.models import Profile
from app.auth.profiles import ProfileConflictError, ProfileNotFoundError
from app.auth.schemas import InviteOut, ProfileIn, ProfileOut
from app.container import auth_service, profile_service, remove_profile as remove_profile_everywhere
from app.core.db import get_session
from app.extensions import ProfileDataError

router = APIRouter(prefix="/api/profiles", tags=["profiles"], dependencies=[Depends(require_owner)])


def _out(session: Session, profile: Profile) -> ProfileOut:
    assert profile.id is not None
    invite = auth_service.invites.live(session, profile.id)
    return ProfileOut(
        id=profile.id, name=profile.name, is_owner=profile.is_owner, created_at=profile.created_at,
        invite_expires_at=invite.expires_at if invite else None,
    )


def _not_found(e: ProfileNotFoundError) -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, str(e))


@router.get("", response_model=list[ProfileOut])
def list_profiles(session: Session = Depends(get_session)):
    """The owner's first, then friends' in the order they were added."""
    return [_out(session, p) for p in profile_service.list(session)]


@router.post("", response_model=ProfileOut, status_code=status.HTTP_201_CREATED)
def create_profile(body: ProfileIn, session: Session = Depends(get_session)):
    try:
        return _out(session, profile_service.create(session, body.name))
    except ProfileConflictError as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from e


@router.patch("/{profile_id}", response_model=ProfileOut)
def rename_profile(profile_id: int, body: ProfileIn, session: Session = Depends(get_session)):
    try:
        return _out(session, profile_service.rename(session, profile_id, body.name))
    except ProfileNotFoundError as e:
        raise _not_found(e) from e


@router.delete("/{profile_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_profile(profile_id: int, session: Session = Depends(get_session)):
    """A friend's profile with its devices (signed out), invite, library and Google
    account (revoked at Google)."""
    try:
        await remove_profile_everywhere(session, profile_id)
    except ProfileNotFoundError as e:
        raise _not_found(e) from e
    except ProfileConflictError as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from e
    except ProfileDataError as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(e)) from e


@router.post("/{profile_id}/invites", response_model=InviteOut, status_code=status.HTTP_201_CREATED)
def create_invite(profile_id: int, request: Request, session: Session = Depends(get_session)):
    """A new one-use code for the profile (its earlier unused one stops working). The
    code is returned this once; the link carries it in the fragment."""
    try:
        code, expires_at = auth_service.invites.create(session, profile_id)
    except ProfileNotFoundError as e:
        raise _not_found(e) from e
    scheme = request.headers.get("x-forwarded-proto", request.url.scheme)
    host = request.headers.get("host", request.url.netloc)
    return InviteOut(code=code, url=f"{scheme}://{host}/join#{code}", expires_at=expires_at)


@router.delete("/{profile_id}/invites", status_code=status.HTTP_204_NO_CONTENT)
def cancel_invite(profile_id: int, session: Session = Depends(get_session)):
    auth_service.invites.cancel(session, profile_id)
