from typing import Literal

from pydantic import BaseModel, Field

from app.core.types import UtcDatetime


class SessionOut(BaseModel):
    authenticated: bool
    via: Literal["api_key", "device"] | None = None
    device_id: int | None = None
    device_name: str | None = None
    # Whose library this browser sees (the API key: the owner's).
    profile_id: int | None = None
    profile_name: str | None = None
    is_owner: bool = False


class KeyLogin(BaseModel):
    key: str = Field(min_length=1, max_length=200)
    name: str = Field(default="", max_length=60, description="This browser's device name; empty: the app words one")


class PairingStarted(BaseModel):
    pairing_id: str
    code: str
    expires_at: UtcDatetime


class PairingStatus(BaseModel):
    status: Literal["pending", "approved", "expired"]


class PairingApprove(BaseModel):
    code: str = Field(pattern=r"^\d{6}$")
    name: str = Field(default="Tesla", min_length=1, max_length=60)


class PlayerSessionCreate(BaseModel):
    emby_token: str = Field(min_length=8, max_length=200)
    emby_user_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9-]+$")


class DeviceOut(BaseModel):
    id: int
    name: str
    user_agent: str
    created_at: UtcDatetime
    last_seen_at: UtcDatetime
    revoked_at: UtcDatetime | None
    profile_id: int | None = Field(description="The profile it's signed in to (null: from before profiles = the owner's)")


class InviteRedeem(BaseModel):
    code: str = Field(min_length=1, max_length=20, description="XXXX-XXXX; case, dashes and spaces don't matter")
    name: str = Field(default="Phone", min_length=1, max_length=60, description="This browser's device name")


class ProfileIn(BaseModel):
    name: str = Field(min_length=1, max_length=40, pattern=r"\S")


class ProfileOut(BaseModel):
    id: int
    name: str
    is_owner: bool
    created_at: UtcDatetime
    invite_expires_at: UtcDatetime | None = Field(None, description="When its unused invite expires, if it has one")


class InviteOut(BaseModel):
    code: str = Field(description="XXXX-XXXX, shown once (only its hash is kept)")
    url: str = Field(description="https://<host>/join#XXXX-XXXX: the code is in the fragment, never sent to a server")
    expires_at: UtcDatetime
