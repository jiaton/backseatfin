"""Shared by the profile tests: an app client with fake YouTube ports, and friends."""

import pytest
from fastapi.testclient import TestClient

from app.container import auth_service, tube_service
from app.core.db import get_session
from app.main import app
from tests.test_tube_service import FakeSource, FakeWeb

KEY = {"X-API-Key": "test-key"}


@pytest.fixture
def owner_client(session_factory, monkeypatch, owner):
    def override():
        with session_factory() as s:
            yield s

    app.dependency_overrides[get_session] = override
    monkeypatch.setattr(tube_service, "_source", FakeSource())
    monkeypatch.setattr(tube_service, "_web", FakeWeb())
    auth_service.pairings._by_id.clear()
    auth_service.invites._failures.clear()
    yield TestClient(app, headers=KEY)
    app.dependency_overrides.clear()


def add_friend(owner_client: TestClient, name: str = "Sam") -> tuple[TestClient, int]:
    """A friend's profile and a browser signed in to it through an invite."""
    profile_id = owner_client.post("/api/profiles", json={"name": name}).json()["id"]
    browser = TestClient(app)
    join(browser, invite(owner_client, profile_id))
    return browser, profile_id


def invite(owner_client: TestClient, profile_id: int) -> str:
    r = owner_client.post(f"/api/profiles/{profile_id}/invites")
    assert r.status_code == 201
    return r.json()["code"]


def join(browser: TestClient, code: str, status: int = 200):
    r = browser.post("/api/auth/invites/redeem", json={"code": code, "name": "Phone"})
    assert r.status_code == status, r.text
    return r
