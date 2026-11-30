"""Device sessions + TV-style pairing.

Pairing: an unauthenticated browser (the car) starts a pairing and gets a secret
pairing_id (kept in page memory, used to poll) plus a 6-digit code (shown on screen /
in a QR). An already-authenticated browser (the phone) approves the code. The next poll
with the pairing_id receives the device token — exactly once — as a cookie.

The code alone is useless without an authenticated approver, and the pairing_id is
128 bits and never displayed, so neither needs brute-force protection beyond the
pending-pairing cap.

Every device belongs to a profile: a setup-code or API-key login to the owner's, a
pairing to the approver's, an invite to the invite's (profiles.py, invites.py). A row
from before profiles (profile_id NULL) counts as the owner's.
"""

import hashlib
import secrets
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlmodel import Session, col, select

from app.auth import setup_codes
from app.auth.invites import InviteService
from app.auth.models import Device, Profile, utcnow
from app.auth.pairings import MAX_PENDING_PAIRINGS, PairingRegistry, TooManyPairingsError, UnknownCodeError  # noqa: F401
from app.auth.player_sessions import PlayerSessionStore
from app.auth.ports import EmbyTokenVerifierPort
from app.auth.profiles import owner_id

LAST_SEEN_RESOLUTION = timedelta(minutes=10)


class InvalidCredentialsError(Exception):
    pass


class NotFoundError(Exception):
    pass


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass(frozen=True)
class Principal:
    via: str  # "api_key" | "device" | "player"
    device_id: int | None = None
    device_name: str | None = None
    # Whose library (devices and the API key: the owner's); None for an Emby player
    # session, which only plays.
    profile_id: int | None = None
    is_owner: bool = False
    # Set only for via="player": the Emby login the player session was minted from.
    emby_token: str | None = None
    emby_user_id: str | None = None


class AuthService:
    def __init__(
        self,
        api_key: str,
        pairings: PairingRegistry | None = None,
        emby_verifier: EmbyTokenVerifierPort | None = None,
        player_sessions: PlayerSessionStore | None = None,
        invites: InviteService | None = None,
    ) -> None:
        self._api_key = api_key
        self.pairings = pairings or PairingRegistry()
        self._emby_verifier = emby_verifier
        self.player_sessions = player_sessions or PlayerSessionStore()
        self.invites = invites or InviteService()

    # --- credentials -------------------------------------------------------------------

    def check_api_key(self, candidate: str) -> bool:
        # No key configured = no key accepted (an empty one would otherwise match "").
        return bool(self._api_key) and secrets.compare_digest(candidate.encode(), self._api_key.encode())

    def authenticate_device(self, session: Session, token: str) -> Device | None:
        device = session.exec(select(Device).where(Device.token_hash == hash_token(token))).first()
        if device is None or device.revoked_at is not None:
            return None
        now = utcnow()
        last = device.last_seen_at if device.last_seen_at.tzinfo else device.last_seen_at.replace(tzinfo=timezone.utc)
        if now - last > LAST_SEEN_RESOLUTION:
            device.last_seen_at = now
            session.add(device)
            session.commit()
            session.refresh(device)
        return device

    def api_key_principal(self, session: Session) -> Principal:
        return Principal(via="api_key", profile_id=owner_id(session), is_owner=True)

    def device_principal(self, session: Session, device: Device) -> Principal | None:
        """None when the device's profile is gone (then its cookie is as good as unknown)."""
        profile = session.get(Profile, device.profile_id) if device.profile_id is not None else None
        if device.profile_id is None:
            profile = session.get(Profile, owner_id(session))
        if profile is None:
            return None
        return Principal(
            via="device", device_id=device.id, device_name=device.name, profile_id=profile.id, is_owner=profile.is_owner,
        )

    def _issue(self, session: Session, name: str, user_agent: str, profile_id: int) -> tuple[Device, str]:
        token = secrets.token_urlsafe(32)
        device = Device(name=name, token_hash=hash_token(token), user_agent=user_agent[:500], profile_id=profile_id)
        session.add(device)
        session.commit()
        session.refresh(device)
        return device, token

    def login_with_key(self, session: Session, key: str, name: str, user_agent: str) -> tuple[Device, str]:
        # The setup code is checked only when the key doesn't match, so a script's key
        # never counts as a wrong try at it.
        if not self.check_api_key(key) and not setup_codes.redeem(session, key.strip()):
            raise InvalidCredentialsError("wrong setup code or key")
        return self._issue(session, name, user_agent, owner_id(session))

    def join(
        self, session: Session, code: str, name: str, user_agent: str, replacing: int | None = None,
    ) -> tuple[Device, str]:
        """Redeem an invite: a new device in its profile. `replacing`: the device this
        browser was signed in as, signed out now (switching profile)."""
        profile_id = self.invites.redeem(session, code)
        issued = self._issue(session, name, user_agent, profile_id)
        if replacing is not None:
            self.revoke(session, replacing)
        return issued

    async def start_player_session(self, emby_token: str, emby_user_id: str) -> str:
        if self._emby_verifier is None or not await self._emby_verifier.verify_user_token(emby_token, emby_user_id):
            raise InvalidCredentialsError("Emby token rejected")
        return self.player_sessions.create(emby_token, emby_user_id)

    def authenticate_player(self, sid: str) -> Principal | None:
        s = self.player_sessions.get(sid)
        if s is None:
            return None
        return Principal(via="player", emby_token=s.emby_token, emby_user_id=s.emby_user_id)

    # --- pairing -----------------------------------------------------------------------

    def start_pairing(self) -> tuple[str, str, datetime]:
        pid, p = self.pairings.start()
        return pid, p.code, p.expires_at

    def approve_pairing(self, session: Session, code: str, name: str, profile_id: int) -> Device:
        """The new device joins the approver's profile."""
        pairing = self.pairings.find_pending_by_code(code)
        # The paired browser's UA is only known once it polls (finish_pairing then).
        device, token = self._issue(session, name, "", profile_id)
        pairing.token = token
        return device

    def poll_pairing(self, pairing_id: str) -> tuple[str, str | None]:
        return self.pairings.take(pairing_id)

    def finish_pairing(self, session: Session, token: str, user_agent: str, replacing: int | None = None) -> None:
        """The paired browser collected its cookie: note its UA, and sign out the device
        it was before (`replacing`: paired again = switched profile)."""
        device = session.exec(select(Device).where(Device.token_hash == hash_token(token))).first()
        if device is not None:
            device.user_agent = user_agent[:500]
            session.add(device)
            session.commit()
        if replacing is not None and (device is None or replacing != device.id):
            self.revoke(session, replacing)

    # --- device management -------------------------------------------------------------

    def list_devices(self, session: Session, profile_id: int | None = None) -> Sequence[Device]:
        """profile_id None = every profile's (the owner's view)."""
        devices = session.exec(select(Device).order_by(col(Device.created_at).desc())).all()
        if profile_id is None:
            return devices
        return [d for d in devices if self.device_profile(session, d) == profile_id]

    def device_profile(self, session: Session, device: Device) -> int:
        return device.profile_id if device.profile_id is not None else owner_id(session)

    def revoke(self, session: Session, device_id: int, profile_id: int | None = None) -> Device:
        """profile_id: only a device of that profile (a friend revoking their own)."""
        device = session.get(Device, device_id)
        if device is None or (profile_id is not None and self.device_profile(session, device) != profile_id):
            raise NotFoundError(f"device {device_id} not found")
        if device.revoked_at is None:
            device.revoked_at = utcnow()
            session.add(device)
            session.commit()
            session.refresh(device)
        return device
