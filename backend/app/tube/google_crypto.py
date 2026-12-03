"""Refresh tokens at rest: AES-256-GCM under GOOGLE_TOKEN_KEY, a random nonce per write,
bound to the profile (associated data), so a row copied to another profile won't open."""

import base64
import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

NONCE_BYTES = 12


class TokenKeyError(ValueError):
    pass


def parse_key(value: str) -> bytes:
    """GOOGLE_TOKEN_KEY: 32 bytes, urlsafe base64 (`backseatfin-keygen` prints one)."""
    try:
        key = base64.urlsafe_b64decode(value.strip() + "=" * (-len(value.strip()) % 4))
    except (ValueError, TypeError):
        raise TokenKeyError("GOOGLE_TOKEN_KEY is not urlsafe base64") from None
    if len(key) != 32:
        raise TokenKeyError(f"GOOGLE_TOKEN_KEY must be 32 bytes, it is {len(key)}")
    return key


def new_key() -> str:
    return base64.urlsafe_b64encode(os.urandom(32)).decode()


def _aad(profile_id: int) -> bytes:
    return f"backseatfin:google:{profile_id}".encode()


def encrypt(key: bytes, profile_id: int, token: str) -> str:
    nonce = os.urandom(NONCE_BYTES)
    return base64.urlsafe_b64encode(nonce + AESGCM(key).encrypt(nonce, token.encode(), _aad(profile_id))).decode()


def decrypt(key: bytes, profile_id: int, stored: str) -> str:
    """TokenKeyError: stored under another key (or for another profile)."""
    try:
        raw = base64.urlsafe_b64decode(stored)
        return AESGCM(key).decrypt(raw[:NONCE_BYTES], raw[NONCE_BYTES:], _aad(profile_id)).decode()
    except (InvalidTag, ValueError):
        raise TokenKeyError("the stored token doesn't open with this GOOGLE_TOKEN_KEY") from None
