"""Profiles: the owner's (exactly one, created at the first start or by the one-off copy
of the pre-profile data) and up to MAX_FRIENDS friends'. Owner-only management; the
routes check that (deps.require_owner)."""

from collections.abc import Callable, Sequence

from sqlmodel import Session, col, delete, select

from app.auth.models import Device, Invite, Profile

MAX_FRIENDS = 10
OWNER_NAME = "Owner"


class ProfileNotFoundError(Exception):
    pass


class ProfileConflictError(Exception):
    """Not allowed in this state: the owner's profile can't go, too many profiles."""


def ensure_owner(session: Session) -> Profile:
    """The owner's profile, created if missing (not committed: the caller commits)."""
    owner = session.exec(select(Profile).where(col(Profile.is_owner).is_(True))).first()
    if owner is None:
        owner = Profile(name=OWNER_NAME, is_owner=True)
        session.add(owner)
        session.flush()
    return owner


def owner_id(session: Session) -> int:
    owner = session.exec(select(Profile).where(col(Profile.is_owner).is_(True))).first()
    if owner is None:  # only before init_db ran (tests on a bare schema)
        owner = ensure_owner(session)
        session.commit()
    assert owner.id is not None
    return owner.id


class ProfileService:
    def __init__(self, forget_profile_data: Callable[[Session, int], None] = lambda s, pid: None) -> None:
        # Wired in the container: removes the profile's YouTube library (tube domain).
        self._forget_data = forget_profile_data

    def list(self, session: Session) -> Sequence[Profile]:
        return session.exec(select(Profile).order_by(col(Profile.is_owner).desc(), col(Profile.created_at))).all()

    def get(self, session: Session, profile_id: int) -> Profile:
        profile = session.get(Profile, profile_id)
        if profile is None:
            raise ProfileNotFoundError(f"profile {profile_id} not found")
        return profile

    def create(self, session: Session, name: str) -> Profile:
        friends = session.exec(select(Profile.id).where(col(Profile.is_owner).is_(False))).all()
        if len(friends) >= MAX_FRIENDS:
            raise ProfileConflictError(f"at most {MAX_FRIENDS} profiles besides yours")
        profile = Profile(name=name.strip())
        session.add(profile)
        session.commit()
        session.refresh(profile)
        return profile

    def rename(self, session: Session, profile_id: int, name: str) -> Profile:
        profile = self.get(session, profile_id)
        profile.name = name.strip()
        session.add(profile)
        session.commit()
        session.refresh(profile)
        return profile

    def check_removable(self, session: Session, profile_id: int) -> Profile:
        profile = self.get(session, profile_id)
        if profile.is_owner:
            raise ProfileConflictError("the owner's profile can't be removed")
        return profile

    def sign_out(self, session: Session, profile_id: int) -> None:
        """Its devices' cookies are unknown from now on, and its invite no longer works."""
        session.exec(delete(Device).where(col(Device.profile_id) == profile_id))
        session.exec(delete(Invite).where(col(Invite.profile_id) == profile_id))
        session.commit()

    def remove(self, session: Session, profile_id: int) -> None:
        """A friend's profile with everything in it: its devices are signed out (their
        rows go, so their cookies are unknown), its invite and its library go."""
        profile = self.check_removable(session, profile_id)
        session.exec(delete(Device).where(col(Device.profile_id) == profile_id))
        session.exec(delete(Invite).where(col(Invite.profile_id) == profile_id))
        session.delete(profile)
        session.commit()
        self._forget_data(session, profile_id)
