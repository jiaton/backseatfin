"""Secrets at rest: AES-256-GCM under TOKEN_KEY, a random nonce per write, bound to what
the secret is for and to the profile (associated data), so a row copied to another profile
won't open."""

import base64
import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

NONCE_BYTES = 12


class TokenKeyError(ValueError):
    pass


def parse_key(value: str, name: str = "TOKEN_KEY") -> bytes:
    """TOKEN_KEY: 32 bytes, urlsafe base64 (`backseatfin-keygen` prints one). `name`: the
    setting it was read from, for the error."""
    try:
        key = base64.urlsafe_b64decode(value.strip() + "=" * (-len(value.strip()) % 4))
    except (ValueError, TypeError):
        raise TokenKeyError(f"{name} is not urlsafe base64") from None
    if len(key) != 32:
        raise TokenKeyError(f"{name} must be 32 bytes, it is {len(key)}")
    return key


def new_key() -> str:
    return base64.urlsafe_b64encode(os.urandom(32)).decode()


def _aad(purpose: str, profile_id: int) -> bytes:
    # Part of every stored value: changing it makes them all unreadable.
    return f"backseatfin:{purpose}:{profile_id}".encode()


def encrypt(key: bytes, purpose: str, profile_id: int, secret: str) -> str:
    """`purpose`: a fixed name for the kind of secret ("google"); decrypt needs the same."""
    nonce = os.urandom(NONCE_BYTES)
    sealed = AESGCM(key).encrypt(nonce, secret.encode(), _aad(purpose, profile_id))
    return base64.urlsafe_b64encode(nonce + sealed).decode()


def decrypt(key: bytes, purpose: str, profile_id: int, stored: str) -> str:
    """TokenKeyError: stored under another key (or for another purpose or profile)."""
    try:
        raw = base64.urlsafe_b64decode(stored)
        return AESGCM(key).decrypt(raw[:NONCE_BYTES], raw[NONCE_BYTES:], _aad(purpose, profile_id)).decode()
    except (InvalidTag, ValueError):
        raise TokenKeyError("the stored secret doesn't open with this TOKEN_KEY") from None
