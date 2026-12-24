"""Secrets at rest (core/secrets.py) and the setting that holds their key."""

import base64

import pytest

from app.core import secrets
from app.core.config import Settings
from app.tube.google_service import SECRET_PURPOSE

SECRET = "1//refresh-token"
KEY = secrets.new_key()
# Written by the code before TOKEN_KEY (tube/google_crypto.py) for profile 7, under a key
# made for this test: bytes 0 to 31.
OLD_KEY = base64.urlsafe_b64encode(bytes(range(32))).decode()
OLD_STORED = "QB0cdaZl8Lyx-UAbIzGLgRN6Nu6lRveO8WbnsR2YAIUZCOMHk9-aCIPPcgg="
GOOGLE = {"GOOGLE_CLIENT_ID": "id", "GOOGLE_CLIENT_SECRET": "secret", "GOOGLE_REDIRECT_URI": "https://bsf.example.com/api/google/callback"}


@pytest.fixture
def settings_with(monkeypatch):
    def make(**env: str) -> Settings:
        for name in ("TOKEN_KEY", "GOOGLE_TOKEN_KEY", *GOOGLE):
            monkeypatch.delenv(name, raising=False)
        for name, value in env.items():
            monkeypatch.setenv(name, value)
        return Settings(_env_file=None)

    return make


def test_stored_secrets_get_a_fresh_nonce_and_open_only_for_their_profile_and_purpose():
    key = secrets.parse_key(KEY)
    a, b = secrets.encrypt(key, "google", 1, SECRET), secrets.encrypt(key, "google", 1, SECRET)
    assert a != b and secrets.decrypt(key, "google", 1, a) == SECRET
    for other in [(key, "google", 2), (key, "other", 1), (secrets.parse_key(secrets.new_key()), "google", 1)]:
        with pytest.raises(secrets.TokenKeyError):
            secrets.decrypt(*other, a)


@pytest.mark.parametrize("bad", ["dG9vIHNob3J0", "", "not base64 é"])
def test_a_bad_key_is_refused_without_repeating_it(bad):
    with pytest.raises(secrets.TokenKeyError) as e:
        secrets.parse_key(bad)
    assert not bad or bad not in str(e.value)


@pytest.mark.parametrize("name", ["TOKEN_KEY", "GOOGLE_TOKEN_KEY"])
def test_a_token_stored_by_the_old_code_opens_under_either_name(settings_with, name):
    key = secrets.parse_key(settings_with(**{name: OLD_KEY}).secrets_key)
    assert secrets.decrypt(key, SECRET_PURPOSE, 7, OLD_STORED) == SECRET


def test_token_key_wins_over_its_old_name_unless_empty(settings_with):
    assert settings_with(TOKEN_KEY=KEY, GOOGLE_TOKEN_KEY=OLD_KEY).secrets_key == KEY
    # .env.example's empty TOKEN_KEY= next to an existing GOOGLE_TOKEN_KEY.
    assert settings_with(TOKEN_KEY="", GOOGLE_TOKEN_KEY=OLD_KEY).secrets_key == OLD_KEY


@pytest.mark.parametrize("name", ["TOKEN_KEY", "GOOGLE_TOKEN_KEY"])
def test_google_is_on_only_with_all_four_settings(settings_with, name):
    env = {**GOOGLE, name: KEY}
    assert settings_with(**env).google_configured
    for missing in env:
        assert not settings_with(**{k: v for k, v in env.items() if k != missing}).google_configured
