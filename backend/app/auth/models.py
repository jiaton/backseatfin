from datetime import datetime, timezone

from sqlmodel import Field, SQLModel


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Device(SQLModel, table=True):
    """A browser that holds a long-lived session cookie (the car, a phone). Only the
    SHA-256 of the token is stored; the raw token only ever exists in the cookie."""

    id: int | None = Field(default=None, primary_key=True)
    name: str
    token_hash: str = Field(unique=True, index=True)
    user_agent: str = ""
    created_at: datetime = Field(default_factory=utcnow)
    last_seen_at: datetime = Field(default_factory=utcnow)
    revoked_at: datetime | None = None
    # The profile it's signed in to. NULL (rows from before profiles) = the owner's.
    profile_id: int | None = None


class SetupCode(SQLModel, table=True):
    """A one-time 6-digit code that signs in a browser without the API key: issued at
    the first start (no devices yet) and by the `backseatfin-code` command. One row at
    most; the server and the command share it through the database."""

    id: int | None = Field(default=1, primary_key=True)
    code_hash: str
    expires_at: datetime
    attempts: int = 0


class Profile(SQLModel, table=True):
    """Whose YouTube library this is: the owner's (exactly one) or a friend's. Devices
    belong to one; history, follows, watch later and searches are kept per profile."""

    id: int | None = Field(default=None, primary_key=True)
    name: str
    is_owner: bool = False
    created_at: datetime = Field(default_factory=utcnow)


class Invite(SQLModel, table=True):
    """A one-use code that signs a browser in to a friend's profile. Only its hash is
    stored; one live invite per profile (a new one replaces it)."""

    id: int | None = Field(default=None, primary_key=True)
    profile_id: int = Field(index=True)
    code_hash: str = Field(index=True)
    expires_at: datetime
    used_at: datetime | None = None
    created_at: datetime = Field(default_factory=utcnow)
