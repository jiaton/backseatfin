"""Auth dependencies used by every protected route.

Admin routes (require_auth) accept the X-API-Key header (scripts, curl) or the device
session cookie (browsers; logging in with a setup code or the key mints a device
cookie).
Player routes (require_player / require_ws_player) additionally accept the Emby player
session cookie minted on the car host — that one grants playback only, never admin.
Owner-only routes (require_owner) answer a valid friend device 404, like a route that
isn't there: 401/403 stay for a presented *wrong* credential (the fail2ban contract)."""

from fastapi import Depends, HTTPException, Request, WebSocket, WebSocketException, status
from sqlmodel import Session

from app.auth.service import AuthService, Principal
from app.container import auth_service
from app.core.config import settings
from app.core.db import get_session
from app.stream.ports import Claimant, Viewer

COOKIE_NAME = "bsf_device"
COOKIE_MAX_AGE = 400 * 24 * 3600  # Chrome's cap for cookie lifetime
PLAYER_COOKIE_NAME = "bsf_player"
PLAYER_COOKIE_MAX_AGE = 12 * 3600

# Sentinel: a credential was presented and it was wrong (→ 401, which fail2ban counts).
_INVALID = Principal(via="invalid")


def resolve_principal(
    headers_key: str | None, cookie: str | None, session: Session, service: AuthService = auth_service
) -> Principal | None:
    """None = no credential presented. Raises nothing; callers decide 401 vs 200."""
    if headers_key:
        return service.api_key_principal(session) if service.check_api_key(headers_key) else _INVALID
    if cookie:
        device = service.authenticate_device(session, cookie)
        return (service.device_principal(session, device) if device else None) or _INVALID
    return None


def resolve_player_principal(
    headers_key: str | None, cookie: str | None, player_cookie: str | None, session: Session,
    service: AuthService = auth_service,
) -> Principal | None:
    p = resolve_principal(headers_key, cookie, session, service)
    if p is not None:
        return p
    if player_cookie:
        return service.authenticate_player(player_cookie) or _INVALID
    return None


def is_valid(p: Principal | None) -> bool:
    return p is not None and p is not _INVALID


def viewer_for(p: Principal) -> Viewer:
    return Viewer(emby_token=p.emby_token, emby_user_id=p.emby_user_id, profile_id=p.profile_id)


def claimant_for(p: Principal) -> Claimant:
    """Who a stream slot is for (stream.slots): the owner's profile and the API key come
    first, and so do Emby player sessions of the users in PRIORITY_EMBY_USERS (the
    owner's own Emby account); a friend's profile and other Emby users don't."""
    if p.via == "player":
        return Claimant(key=f"emby:{p.emby_user_id}", priority=p.emby_user_id in settings.priority_emby_user_ids)
    if p.via == "api_key":
        return Claimant(key="api_key", priority=True)
    return Claimant(key=f"profile:{p.profile_id}", priority=p.is_owner)


def require_auth(request: Request, session: Session = Depends(get_session)) -> Principal:
    p = resolve_principal(request.headers.get("x-api-key"), request.cookies.get(COOKIE_NAME), session)
    if not is_valid(p):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not authenticated")
    assert p is not None
    return p


def current_profile(p: Principal = Depends(require_auth)) -> int:
    """The profile whose library a /api/tube route reads and writes."""
    assert p.profile_id is not None  # devices and the API key always have one
    return p.profile_id


def require_owner(p: Principal = Depends(require_auth)) -> Principal:
    if not p.is_owner:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not found")
    return p


def require_player(request: Request, session: Session = Depends(get_session)) -> Principal:
    p = resolve_player_principal(
        request.headers.get("x-api-key"), request.cookies.get(COOKIE_NAME),
        request.cookies.get(PLAYER_COOKIE_NAME), session,
    )
    if not is_valid(p):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not authenticated")
    assert p is not None
    return p


def require_ws_player(websocket: WebSocket, session: Session = Depends(get_session)) -> Principal:
    # Same-origin WebSocket handshakes carry cookies, so the car needs nothing extra.
    p = resolve_player_principal(
        websocket.headers.get("x-api-key"), websocket.cookies.get(COOKIE_NAME),
        websocket.cookies.get(PLAYER_COOKIE_NAME), session,
    )
    if not is_valid(p):
        raise WebSocketException(code=status.WS_1008_POLICY_VIOLATION, reason="not authenticated")
    assert p is not None
    return p
