"""A profile's Google account and its own playlists, against a fake YouTubeAccountPort
(never the real Google)."""

import asyncio
import base64
import hashlib
import logging
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient
from sqlmodel import select

import app.container as container
import app.tube.google_routes as google_routes
import app.tube.library_routes as library_routes
import app.tube.routes as tube_routes
from app.container import tube_service
from app.core.config import settings
from app.main import app, hide_credentials
from app.tube import google_crypto
from app.tube.google_ports import (
    SCOPE,
    ForbiddenError,
    GoogleChannel,
    GoogleUnavailableError,
    InvalidGrantError,
    QuotaExceededError,
    RemoteItem,
    TokenGrant,
)
from app.tube.google_removals import DROP_AFTER_DAYS, KEEP_DAYS, MAX_TRIES, PlaylistRemovals, next_quota_day
from app.tube.google_service import GoogleService
from app.tube.google_titles import REFRESH_AFTER_DAYS
from app.tube.models import GoogleAccount, PlaylistFollow, PlaylistItem, PlaylistRemoval
from app.tube.ports import VideoCard
from app.tube.worker import FeedRefreshLoop
from tests.profile_helpers import add_friend
from tests.test_tube_service import VID

MINE = "PLmine000000000000000001"
OTHERS = "PLothers0000000000000002"
SECOND = "PLmine000000000000000003"
REFRESH = "refresh-SECRET-0123456789"
KEY = google_crypto.new_key()


class FakeGoogle:
    def __init__(self):
        self.channel = GoogleChannel("UCmine", "My channel")
        self.owners = {MINE: "UCmine", SECOND: "UCmine", OTHERS: "UCsomeoneelse"}
        self.items = {(MINE, VID): [RemoteItem("item-1", VID, 3)], (SECOND, VID): [RemoteItem("item-2", VID, 0)]}
        self.scope = SCOPE
        self.refresh_error: Exception | None = None
        self.delete_error: Exception | None = None
        self.insert_error: Exception | None = None
        self.refreshes = 0
        self.deleted: list[str] = []
        self.inserted: list[tuple] = []
        self.revoked: list[str] = []
        self.owner_calls = 0
        self.channel_error: Exception | None = None
        self.channel_calls = 0
        self.verifiers: list[str] = []

    def authorize_url(self, state, code_challenge):
        return f"https://accounts.example.com/auth?state={state}&code_challenge={code_challenge}"

    async def exchange(self, code, code_verifier):
        if code == "bad":
            raise InvalidGrantError("token exchange: 400 invalid_grant")
        self.verifiers.append(code_verifier)
        return TokenGrant("access-FIRST-token", 3600, REFRESH, self.scope)

    async def refresh(self, refresh_token):
        assert refresh_token == REFRESH
        if self.refresh_error:
            raise self.refresh_error
        self.refreshes += 1
        return TokenGrant(f"access-R{self.refreshes}-token", 3600, None, SCOPE)

    async def my_channel(self, access_token):
        self.channel_calls += 1
        if self.channel_error:
            raise self.channel_error
        return self.channel

    async def playlist_owners(self, access_token, playlist_ids):
        self.owner_calls += 1
        return {p: self.owners[p] for p in playlist_ids if p in self.owners}

    async def list_items(self, access_token, playlist_id, video_id):
        return list(self.items.get((playlist_id, video_id), []))

    async def delete_item(self, access_token, item_id):
        if self.delete_error:
            raise self.delete_error
        self.deleted.append(item_id)

    async def insert_item(self, access_token, playlist_id, video_id, position):
        if self.insert_error:
            raise self.insert_error
        self.inserted.append((playlist_id, video_id, position))
        return "item-new"

    async def revoke(self, token):
        self.revoked.append(token)


class Clock:
    def __init__(self):
        self.now = 1_000_000.0

    def __call__(self):
        return self.now


@pytest.fixture
def google(monkeypatch, session_factory):
    fake = FakeGoogle()
    clock = Clock()
    service = GoogleService(fake, google_crypto.parse_key(KEY), clock=clock)
    removals = PlaylistRemovals(service, session_factory)
    spawned = []
    monkeypatch.setattr(removals, "_spawn", lambda coro: (spawned.append(1), coro.close()))
    for module in (container, google_routes, library_routes, tube_routes):
        monkeypatch.setattr(module, "google_service", service, raising=False)
        monkeypatch.setattr(module, "playlist_removals", removals, raising=False)
    return fake, service, removals, clock, spawned


def _connect(client: TestClient) -> tuple[str, str]:
    url = client.post("/api/google/connect").json()["url"]
    q = parse_qs(urlparse(url).query)
    return q["state"][0], q["code_challenge"][0]


def _callback(state: str, code: str = "good-code", client: TestClient | None = None, **extra) -> str:
    r = (client or TestClient(app)).get("/api/google/callback", params={"code": code, "state": state, **extra},
                                        follow_redirects=False)
    assert r.status_code == 302, r.text
    return r.headers["location"]


def _connected(client: TestClient) -> None:
    state, _ = _connect(client)
    assert _callback(state) == "/settings?google=connected"


def _follow(client, *playlists):
    tube_service._source.playlist_videos = [VideoCard(VID, "Big Buck Bunny"), VideoCard("bbbbbbbbbbb", "Second")]
    for p in playlists:
        assert client.put(f"/api/tube/playlists/{p}/follow").status_code == 200


# --- feature off ------------------------------------------------------------------------


def test_without_the_settings_everything_is_hidden_and_never_401_or_403(owner_client):
    assert container.google_service is None  # the test env sets none of the four
    assert owner_client.get("/api/google/status").json() == {
        "available": False, "connected": False, "channel_title": None, "needs_reconnect": False, "connected_at": None,
    }
    assert owner_client.post("/api/google/connect").status_code == 404
    assert TestClient(app).get("/api/google/callback?code=x&state=y", follow_redirects=False).status_code == 404
    assert owner_client.delete(f"/api/tube/playlists/{MINE}/items/{VID}").status_code == 404
    assert owner_client.put(f"/api/tube/playlists/{MINE}/remove-after-play", json={"enabled": True}).status_code == 404
    assert owner_client.get(f"/api/tube/videos/{VID}/removals").json() == []
    following = owner_client.get("/api/tube/following").json()
    assert following["playlists"] == []


# --- connecting -------------------------------------------------------------------------


def test_connect_and_callback_store_the_refresh_token_encrypted(owner_client, google, session_factory, owner):
    fake, service, *_ = google
    state, challenge = _connect(owner_client)
    assert len(base64.urlsafe_b64decode(state + "==")) >= 16  # 128 random bits
    assert _callback(state) == "/settings?google=connected"
    # PKCE: the verifier sent with the code is the one the challenge was made from.
    digest = base64.urlsafe_b64encode(hashlib.sha256(fake.verifiers[0].encode()).digest()).rstrip(b"=").decode()
    assert digest == challenge
    with session_factory() as s:
        row = s.get(GoogleAccount, owner)
        assert row.refresh_token_enc != REFRESH and REFRESH not in row.refresh_token_enc
        assert google_crypto.decrypt(google_crypto.parse_key(KEY), owner, row.refresh_token_enc) == REFRESH
    status = owner_client.get("/api/google/status").json()
    assert status["available"] and status["connected"] and status["channel_title"] == "My channel"
    assert not status["needs_reconnect"] and status["connected_at"].endswith("Z")
    assert REFRESH not in owner_client.get("/api/google/status").text


def test_a_bad_expired_or_used_state_redirects_never_401_or_403(owner_client, google):
    fake, service, removals, clock, _ = google
    assert _callback("made-up") == "/settings?google=failed"
    assert _callback("") == "/settings?google=failed"
    r = TestClient(app).get("/api/google/callback", follow_redirects=False)  # no params at all
    assert r.status_code == 302 and r.headers["location"] == "/settings?google=failed"
    state, _ = _connect(owner_client)
    assert _callback(state) == "/settings?google=connected"
    assert _callback(state) == "/settings?google=failed"  # used
    state, _ = _connect(owner_client)
    clock.now += 601
    assert _callback(state) == "/settings?google=failed"  # expired
    state, _ = _connect(owner_client)
    assert _callback(state, code="bad") == "/settings?google=failed"  # Google refused the code
    state, _ = _connect(owner_client)
    assert _callback(state, error="access_denied") == "/settings?google=denied"
    assert _callback(state) == "/settings?google=failed"  # declined = spent
    fake.scope = "openid"  # the YouTube box unticked on the consent page
    state, _ = _connect(owner_client)
    assert _callback(state) == "/settings?google=failed"


def test_the_state_connects_the_profile_that_asked(owner_client, google, session_factory):
    phone, sam = add_friend(owner_client)
    state, _ = _connect(phone)
    _callback(state)  # in any browser: the state says whose
    assert phone.get("/api/google/status").json()["connected"]
    assert not owner_client.get("/api/google/status").json()["connected"]


def test_access_tokens_are_refreshed_shortly_before_they_expire(owner_client, google, session_factory, owner):
    fake, service, removals, clock, _ = google
    _connected(owner_client)
    with session_factory() as s:
        assert asyncio.run(service.access_token(s, owner)) == "access-FIRST-token"  # from the exchange
        clock.now += 3600 - 61
        assert asyncio.run(service.access_token(s, owner)) == "access-FIRST-token"
        clock.now += 2  # under 60 s left
        assert asyncio.run(service.access_token(s, owner)) == "access-R1-token"
        assert asyncio.run(service.access_token(s, owner)) == "access-R1-token"
    assert fake.refreshes == 1


def test_invalid_grant_needs_reconnect_and_answers_409(owner_client, google):
    fake, service, removals, clock, _ = google
    _connected(owner_client)
    _follow(owner_client, MINE)
    clock.now += 7200
    fake.refresh_error = InvalidGrantError("token refresh: 400 invalid_grant")
    r = owner_client.put(f"/api/tube/playlists/{MINE}/remove-after-play", json={"enabled": True})
    assert r.status_code == 409 and r.json()["detail"]["reason"] == "reconnect"
    assert owner_client.get("/api/google/status").json()["needs_reconnect"] is True
    fake.refresh_error = None
    r = owner_client.delete(f"/api/tube/playlists/{MINE}/items/{VID}")
    assert r.status_code == 409 and r.json()["detail"]["reason"] == "reconnect"  # nothing retried meanwhile
    assert fake.refreshes == 0
    _connected(owner_client)  # reconnecting clears it
    assert owner_client.get("/api/google/status").json()["needs_reconnect"] is False


# --- ownership and the switch ---------------------------------------------------------------


def test_following_says_which_playlists_are_owned_and_only_those_can_switch_on(owner_client, google):
    fake, *_ = google
    _follow(owner_client, MINE, OTHERS)
    out = {p["id"]: p for p in owner_client.get("/api/tube/following").json()["playlists"]}
    assert not out[MINE]["owned"] and not out[OTHERS]["owned"]  # not connected yet
    r = owner_client.put(f"/api/tube/playlists/{MINE}/remove-after-play", json={"enabled": True})
    assert r.status_code == 409 and r.json()["detail"]["reason"] == "not_connected"
    _connected(owner_client)
    out = {p["id"]: p for p in owner_client.get("/api/tube/following").json()["playlists"]}
    assert out[MINE]["owned"] and not out[OTHERS]["owned"]
    calls = fake.owner_calls
    owner_client.get("/api/tube/following")
    assert fake.owner_calls == calls  # cached
    r = owner_client.put(f"/api/tube/playlists/{OTHERS}/remove-after-play", json={"enabled": True})
    assert r.status_code == 409 and r.json()["detail"]["reason"] == "not_owned"
    r = owner_client.put(f"/api/tube/playlists/{MINE}/remove-after-play", json={"enabled": True})
    assert r.status_code == 200 and r.json()["remove_after_play"] and r.json()["owned"]
    out = {p["id"]: p for p in owner_client.get("/api/tube/following").json()["playlists"]}
    assert out[MINE]["remove_after_play"] and not out[OTHERS]["remove_after_play"]
    assert owner_client.put("/api/tube/playlists/PLnotfollowed0000/remove-after-play", json={"enabled": False}).status_code == 404
    video = owner_client.get(f"/api/tube/videos/{VID}", params={"list": f"shelf:{MINE}"}).json()
    assert video["list_owned"] and video["list_remove_after_play"]
    assert not owner_client.get(f"/api/tube/videos/{VID}", params={"list": f"playlist:{OTHERS}"}).json()["list_owned"]
    assert not owner_client.get(f"/api/tube/videos/{VID}", params={"list": "later"}).json()["list_owned"]
    assert not owner_client.get(f"/api/tube/videos/{VID}").json()["list_owned"]


def test_a_403_turns_the_switch_off(owner_client, google, session_factory, owner):
    fake, service, removals, *_ = google
    _connected(owner_client)
    _follow(owner_client, MINE)
    owner_client.put(f"/api/tube/playlists/{MINE}/remove-after-play", json={"enabled": True})
    fake.delete_error = ForbiddenError("playlistItems.delete: 403 playlistItemsNotAccessible")
    owner_client.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 620})
    with session_factory() as s:
        asyncio.run(removals.run_pending(s))
        assert s.get(PlaylistFollow, (owner, MINE)).remove_after_play is False
        assert s.exec(select(PlaylistRemoval)).one().state == "failed"
        assert s.get(PlaylistItem, (MINE, VID)) is not None  # still there on YouTube: back on the shelf
    out = owner_client.get("/api/tube/following").json()["playlists"][0]
    assert out["owned"] is False and out["remove_after_play"] is False


# --- removing after watching ----------------------------------------------------------------


def _ready(owner_client, google, *playlists_on):
    _connected(owner_client)
    _follow(owner_client, MINE, SECOND, OTHERS)
    for p in playlists_on:
        assert owner_client.put(f"/api/tube/playlists/{p}/remove-after-play", json={"enabled": True}).status_code == 200


def test_finishing_a_video_removes_it_only_from_owned_playlists_switched_on(owner_client, google, session_factory, owner):
    fake, service, removals, clock, spawned = google
    _ready(owner_client, google, MINE)
    with session_factory() as s:  # someone else's playlist with the switch forced on: never touched
        row = s.get(PlaylistFollow, (owner, OTHERS))
        row.remove_after_play = True
        s.add(row)
        s.commit()
    fake.owners[OTHERS] = "UCsomeoneelse"
    fake.items[(OTHERS, VID)] = [RemoteItem("theirs", VID, 0)]
    fake.delete_error = None
    owner_client.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 100})
    with session_factory() as s:
        assert s.exec(select(PlaylistRemoval)).all() == []  # not finished: nothing
    owner_client.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 620})  # within 30 s of 635
    assert spawned == [1]  # started at once
    with session_factory() as s:
        queued = {r.playlist_id: r for r in s.exec(select(PlaylistRemoval)).all()}
        assert set(queued) == {MINE, OTHERS}  # SECOND has the switch off
        assert s.get(PlaylistItem, (MINE, VID)) is None  # off the shelf at once
        assert s.get(PlaylistItem, (SECOND, VID)) is not None
    fake.delete_error = None

    async def run():
        with session_factory() as s:
            # OTHERS answers 403 on delete in real life; here the fake would delete, so make it.
            original = fake.delete_item

            async def delete(token, item_id):
                if item_id == "theirs":
                    raise ForbiddenError("403 forbidden")
                await original(token, item_id)
            fake.delete_item = delete
            await removals.run_pending(s)
    asyncio.run(run())
    assert fake.deleted == ["item-1"]
    with session_factory() as s:
        done = s.exec(select(PlaylistRemoval).where(PlaylistRemoval.playlist_id == MINE)).one()
        assert (done.state, done.position, done.playlist_item_id, done.auto) == ("done", 3, "item-1", True)
        assert s.get(PlaylistFollow, (owner, OTHERS)).remove_after_play is False
    owner_client.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 630})  # finished already
    assert spawned == [1]
    removed = owner_client.get(f"/api/tube/videos/{VID}/removals").json()
    assert [(r["playlist_id"], r["state"], r["auto"], r["playlist_title"]) for r in removed] == [
        (OTHERS, "failed", True, "Car list"), (MINE, "done", True, "Car list"),
    ]


def test_up_next_goes_on_after_the_video_the_switch_took_out(owner_client, google, session_factory):
    """Regression: the switch takes a video out once it counts as watched (30 s before
    the end), so at the end /next didn't find it in the list any more and said nothing."""
    fake, service, removals, clock, spawned = google
    _connected(owner_client)
    tube_service._source.playlist_videos = [VideoCard("aaaaaaaaaaa", "First"), VideoCard(VID, "Big Buck Bunny"), VideoCard("ccccccccccc", "Third")]
    assert owner_client.put(f"/api/tube/playlists/{MINE}/follow").status_code == 200
    assert owner_client.put(f"/api/tube/playlists/{MINE}/remove-after-play", json={"enabled": True}).status_code == 200
    fake.items[(MINE, VID)] = [RemoteItem("item-1", VID, 1)]

    def nxt(kind):
        r = owner_client.get("/api/tube/next", params={"list": f"{kind}:{MINE}", "after": VID})
        assert r.status_code == 200, r.text
        return r.json() and r.json()["id"]

    before = {"shelf": nxt("shelf"), "playlist": nxt("playlist")}
    assert before["shelf"] and before["playlist"] == "ccccccccccc"
    owner_client.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 620, "duration_seconds": 635})
    with session_factory() as s:
        assert s.get(PlaylistItem, (MINE, VID)) is None  # off the shelf: the switch did it
    assert nxt("shelf") == before["shelf"]  # pending: from where it was on the shelf

    asyncio.run(_run_pending(removals, session_factory))
    # YouTube's own list no longer has it either (read again): its old position.
    tube_service._source.playlist_videos = [VideoCard("aaaaaaaaaaa", "First"), VideoCard("ccccccccccc", "Third")]
    tube_service._playlists.drop(MINE)
    assert nxt("playlist") == "ccccccccccc"
    assert nxt("shelf") == before["shelf"]
    # Undone: it's back in the list, so it's found as before; a video never in it: nothing.
    removal = owner_client.get(f"/api/tube/videos/{VID}/removals").json()[0]
    owner_client.post(f"/api/tube/removals/{removal['id']}/undo")
    assert nxt("shelf") == before["shelf"]
    r = owner_client.get("/api/tube/next", params={"list": f"shelf:{MINE}", "after": "zzzzzzzzzzz"})
    assert r.status_code == 200 and r.json() is None


async def _run_pending(removals, session_factory):
    with session_factory() as s:
        await removals.run_pending(s)


def test_a_failing_removal_is_retried_then_given_up(owner_client, google, session_factory):
    fake, service, removals, *_ = google
    _ready(owner_client, google, MINE)
    fake.delete_error = GoogleUnavailableError("503")
    owner_client.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 620})
    with session_factory() as s:
        for attempt in range(1, MAX_TRIES):
            asyncio.run(removals.run_pending(s))
            r = s.exec(select(PlaylistRemoval)).one()
            assert (r.state, r.tries) == ("pending", attempt)
        asyncio.run(removals.run_pending(s))
        s.refresh(r)
        assert (r.state, r.tries) == ("failed", MAX_TRIES)
        assert s.get(PlaylistItem, (MINE, VID)) is not None


def test_quota_waits_for_the_next_day(owner_client, google, session_factory):
    from datetime import datetime, timezone

    fake, service, removals, *_ = google
    _ready(owner_client, google, MINE)
    fake.delete_error = QuotaExceededError("403 quotaExceeded")
    owner_client.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 620})
    with session_factory() as s:
        asyncio.run(removals.run_pending(s))
        r = s.exec(select(PlaylistRemoval)).one()
        assert (r.state, r.tries, r.last_error) == ("pending", 0, "quota") and r.next_try_at is not None
        fake.delete_error = None
        asyncio.run(removals.run_pending(s))  # not due yet
        assert fake.deleted == []
        r.next_try_at = datetime(2000, 1, 1, tzinfo=timezone.utc)
        s.add(r)
        s.commit()
        asyncio.run(removals.run_pending(s))
        s.refresh(r)
        assert r.state == "done" and fake.deleted == ["item-1"]
    # 23:00 Pacific → five past midnight Pacific
    t = next_quota_day(datetime(2026, 12, 2, 7, 0, tzinfo=timezone.utc))
    assert t == datetime(2026, 12, 2, 8, 5, tzinfo=timezone.utc)


def test_a_pending_removal_keeps_the_video_off_the_shelf_on_a_re_read(owner_client, google, session_factory):
    fake, service, removals, *_ = google
    _ready(owner_client, google, MINE)
    fake.delete_error = GoogleUnavailableError("503")
    owner_client.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 620})
    with session_factory() as s:
        from app.container import playlist_library
        from app.tube.models import Playlist

        asyncio.run(playlist_library.refresh_playlist(s, s.get(Playlist, MINE)))
        assert s.get(PlaylistItem, (MINE, VID)) is None


# --- by hand, and undo ----------------------------------------------------------------------


def test_remove_by_hand_and_undo_at_the_same_position(owner_client, google, session_factory):
    fake, *_ = google
    _ready(owner_client, google)
    r = owner_client.delete(f"/api/tube/playlists/{MINE}/items/{VID}")
    assert r.status_code == 200, r.text
    removal = r.json()
    assert removal["state"] == "done" and removal["auto"] is False and fake.deleted == ["item-1"]
    with session_factory() as s:
        assert s.get(PlaylistItem, (MINE, VID)) is None
    r = owner_client.post(f"/api/tube/removals/{removal['id']}/undo")
    assert r.status_code == 200 and r.json()["state"] == "undone"
    assert fake.inserted == [(MINE, VID, 3)]
    with session_factory() as s:
        assert s.get(PlaylistItem, (MINE, VID)).title == "Big Buck Bunny"
    assert owner_client.post(f"/api/tube/removals/{removal['id']}/undo").json()["state"] == "undone"  # twice: fine
    assert fake.inserted == [(MINE, VID, 3)]
    assert owner_client.get(f"/api/tube/videos/{VID}/removals").json() == []
    assert owner_client.post("/api/tube/removals/9999/undo").status_code == 404


def test_remove_by_hand_errors_change_nothing(owner_client, google, session_factory):
    fake, *_ = google
    _ready(owner_client, google)
    r = owner_client.delete(f"/api/tube/playlists/{OTHERS}/items/{VID}")
    assert r.status_code == 409 and r.json()["detail"]["reason"] == "not_owned"
    fake.delete_error = QuotaExceededError("403 quotaExceeded")
    r = owner_client.delete(f"/api/tube/playlists/{MINE}/items/{VID}")
    assert r.status_code == 503 and r.json()["detail"]["reason"] == "quota"
    with session_factory() as s:
        assert s.get(PlaylistItem, (MINE, VID)) is not None
        assert s.exec(select(PlaylistRemoval)).all() == []
    assert owner_client.delete(f"/api/tube/playlists/{MINE}/items/short").status_code == 422


def test_a_friend_cannot_undo_someone_elses_removal(owner_client, google):
    _ready(owner_client, google)
    removal = owner_client.delete(f"/api/tube/playlists/{MINE}/items/{VID}").json()
    phone, _ = add_friend(owner_client)
    assert phone.post(f"/api/tube/removals/{removal['id']}/undo").status_code == 404
    assert phone.get(f"/api/tube/videos/{VID}/removals").json() == []


# --- disconnecting --------------------------------------------------------------------------


def test_disconnect_revokes_at_google_and_forgets(owner_client, google, session_factory, owner):
    fake, *_ = google
    _ready(owner_client, google, MINE)
    assert owner_client.post("/api/google/disconnect").status_code == 204
    assert fake.revoked == [REFRESH]
    with session_factory() as s:
        assert s.get(GoogleAccount, owner) is None
        assert s.get(PlaylistFollow, (owner, MINE)).remove_after_play is False
    assert owner_client.get("/api/google/status").json()["connected"] is False
    assert {p["owned"] for p in owner_client.get("/api/tube/following").json()["playlists"]} == {False}


def test_removing_a_profile_revokes_its_google_account(owner_client, google, session_factory):
    fake, *_ = google
    phone, sam = add_friend(owner_client)
    _connected(phone)
    assert owner_client.delete(f"/api/profiles/{sam}").status_code == 204
    assert fake.revoked == [REFRESH]
    with session_factory() as s:
        assert s.get(GoogleAccount, sam) is None


def test_owner_sees_and_disconnects_any_profile_friends_get_404(owner_client, google):
    fake, *_ = google
    phone, sam = add_friend(owner_client)
    _connected(phone)
    accounts = owner_client.get("/api/google/accounts").json()
    assert [(a["profile_id"] != sam, a["connected"]) for a in accounts] == [(True, False), (False, True)]
    assert phone.get("/api/google/accounts").status_code == 404
    assert phone.delete(f"/api/profiles/{sam}/google").status_code == 404
    assert phone.get("/api/google/status").json()["connected"]  # their own: fine
    assert owner_client.delete(f"/api/profiles/{sam}/google").status_code == 204
    assert fake.revoked == [REFRESH] and not phone.get("/api/google/status").json()["connected"]
    assert owner_client.delete("/api/profiles/9999/google").status_code == 404
    assert TestClient(app).get("/api/google/status").status_code == 401  # signed out: as everywhere


# --- secrets stay out of logs ---------------------------------------------------------------


def test_no_token_code_or_state_is_logged(owner_client, google, caplog):
    fake, service, removals, clock, _ = google
    caplog.set_level(logging.DEBUG)
    state, _ = _connect(owner_client)
    _callback(state, code="CODE-very-secret")
    _ready(owner_client, google, MINE)
    owner_client.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 620})
    clock.now += 7200
    fake.refresh_error = InvalidGrantError("token refresh: 400 invalid_grant")
    owner_client.delete(f"/api/tube/playlists/{MINE}/items/{VID}")
    owner_client.post("/api/google/disconnect")
    # The server's log lines (not the test client's own request log, which is the browser's side).
    logged = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    assert "Google account connected" in logged
    for secret in (REFRESH, "access-FIRST-token", "CODE-very-secret", state, *fake.verifiers):
        assert secret not in logged


def test_the_access_log_hides_the_callbacks_code_and_state():
    assert hide_credentials("/api/google/callback?code=4/abc&state=xyz&scope=s") == "/api/google/callback?…"
    assert hide_credentials("/api/google/callback") == "/api/google/callback"
    assert hide_credentials("/api/auth/pairings/abc123") == "/api/auth/pairings/…"
    from app.main import _HidePairingIds

    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                               ("1.2.3.4", "GET", "/api/google/callback?code=c0de&state=s7ate", "1.1", 302), None)
    _HidePairingIds().filter(record)
    assert "c0de" not in record.getMessage() and "s7ate" not in record.getMessage()


def test_stored_tokens_get_a_fresh_nonce_and_open_only_for_their_profile():
    key = google_crypto.parse_key(KEY)
    a, b = google_crypto.encrypt(key, 1, REFRESH), google_crypto.encrypt(key, 1, REFRESH)
    assert a != b and google_crypto.decrypt(key, 1, a) == REFRESH
    with pytest.raises(Exception):
        google_crypto.decrypt(key, 2, a)
    with pytest.raises(google_crypto.TokenKeyError):
        google_crypto.parse_key("dG9vIHNob3J0")


# --- the adapter's mapping (no network) -----------------------------------------------------


def test_the_consent_url_asks_for_one_scope_offline_with_pkce():
    from app.tube.google_adapter import HttpYouTubeAccount

    url = HttpYouTubeAccount("id.apps.example.com", "secret", "https://bsf.example.com/api/google/callback").authorize_url("st", "ch")
    q = parse_qs(urlparse(url).query)
    assert q["scope"] == [SCOPE] and q["access_type"] == ["offline"] and q["prompt"] == ["consent"]
    assert q["code_challenge_method"] == ["S256"] and q["code_challenge"] == ["ch"] and q["state"] == ["st"]
    assert q["redirect_uri"] == ["https://bsf.example.com/api/google/callback"] and "secret" not in url


@pytest.mark.parametrize(("status", "body", "error"), [
    (400, {"error": "invalid_grant", "error_description": "Token has been expired or revoked."}, InvalidGrantError),
    (403, {"error": {"errors": [{"reason": "quotaExceeded"}], "message": "quota"}}, QuotaExceededError),
    (403, {"error": {"errors": [{"reason": "playlistItemsNotAccessible"}], "message": "no"}}, ForbiddenError),
    (403, {"error": {"errors": [{"reason": "rateLimitExceeded"}], "message": "slow"}}, GoogleUnavailableError),
    (503, {}, GoogleUnavailableError),
])
def test_googles_errors_are_told_apart(status, body, error):
    import httpx

    from app.tube.google_adapter import _raise_for

    with pytest.raises(error):
        _raise_for(httpx.Response(status, json=body), "call")


def test_an_old_database_gets_the_remove_after_play_column(tmp_path, monkeypatch):
    from sqlalchemy import create_engine, text

    import app.core.db as db

    eng = create_engine(f"sqlite:///{tmp_path}/old.db")
    with eng.begin() as c:
        c.execute(text("CREATE TABLE playlistfollow (profile_id INTEGER, playlist_id VARCHAR, followed_at DATETIME, "
                       "PRIMARY KEY (profile_id, playlist_id))"))
        c.execute(text("INSERT INTO playlistfollow VALUES (1, 'PLx', '2026-01-01 00:00:00')"))
    monkeypatch.setattr(db, "engine", eng)
    db.init_db()
    with eng.begin() as c:
        assert tuple(c.execute(text("SELECT playlist_id, remove_after_play FROM playlistfollow")).one()) == ("PLx", 0)


def _removal_rows(session_factory, *rows):
    with session_factory() as s:
        for row in rows:
            s.add(PlaylistRemoval(**{"playlist_id": MINE, "title": "A video", **row}))
        s.commit()


def test_disconnect_deletes_the_profiles_removals_and_only_those(owner_client, google, session_factory, owner):
    _ready(owner_client, google, MINE)
    _, friend = add_friend(owner_client)
    _removal_rows(
        session_factory,
        *({"profile_id": owner, "video_id": state, "state": state} for state in ("pending", "done", "failed", "undone")),
        {"profile_id": friend, "video_id": "friends", "state": "done"},
    )
    assert owner_client.post("/api/google/disconnect").status_code == 204
    with session_factory() as s:
        assert [r.video_id for r in s.exec(select(PlaylistRemoval)).all()] == ["friends"]
        assert s.get(PlaylistItem, (MINE, "pending")) is not None  # never removed on YouTube: back on the shelf
        assert s.get(PlaylistItem, (MINE, "done")) is None
    # The owner disconnecting the friend's account does the same.
    assert owner_client.delete(f"/api/profiles/{friend}/google").status_code == 204
    with session_factory() as s:
        assert s.exec(select(PlaylistRemoval)).all() == []


def _one_loop_run(monkeypatch, session_factory, **google):
    """One iteration of the refresh loop, with nothing followed."""

    class Nothing:
        async def refresh_all(self, session):
            pass

        def prune_images(self):
            pass

    async def stop(_):
        raise asyncio.CancelledError

    async def run():
        with monkeypatch.context() as m:
            m.setattr("app.tube.worker.asyncio.sleep", stop)
            with pytest.raises(asyncio.CancelledError):
                await FeedRefreshLoop(Nothing(), Nothing(), Nothing(), session_factory, 1, **google)._run()
    asyncio.run(run())


def test_the_refresh_loop_drops_removals_before_they_are_30_days_old(session_factory, owner, monkeypatch):
    assert KEEP_DAYS == 30
    # The margin covers the wait until the loop's next run.
    assert timedelta(days=KEEP_DAYS - DROP_AFTER_DAYS).total_seconds() >= settings.feed_refresh_interval_seconds
    now = datetime.now(timezone.utc)
    _removal_rows(
        session_factory,
        *({"profile_id": owner, "video_id": f"old-{state}", "state": state, "created_at": now - timedelta(days=DROP_AFTER_DAYS, hours=1)}
          for state in ("pending", "done", "failed", "undone")),
        {"profile_id": owner, "video_id": "fresh", "state": "done", "created_at": now - timedelta(days=DROP_AFTER_DAYS, hours=-1)},
    )
    _one_loop_run(monkeypatch, session_factory)  # without Google: also when it isn't set up (any more)
    with session_factory() as s:
        assert [r.video_id for r in s.exec(select(PlaylistRemoval)).all()] == ["fresh"]


# --- the channel's name: 30 days at most without re-reading it ----------------------------


def _title_read(session_factory, profile_id, days_ago):
    with session_factory() as s:
        row = s.get(GoogleAccount, profile_id)
        row.title_read_at = datetime.now(timezone.utc) - timedelta(days=days_ago)
        s.add(row)
        s.commit()


def _account(session_factory, profile_id):
    with session_factory() as s:
        return s.get(GoogleAccount, profile_id)


def test_an_old_channel_name_is_re_read_and_a_fresh_one_is_not(owner_client, google, session_factory, owner, monkeypatch):
    fake, service, removals, *_ = google
    _connected(owner_client)
    fake.channel_calls = 0
    fake.channel = GoogleChannel("UCmine", "Renamed")
    _title_read(session_factory, owner, REFRESH_AFTER_DAYS - 1)
    _one_loop_run(monkeypatch, session_factory, removals=removals, google=service)
    assert fake.channel_calls == 0 and _account(session_factory, owner).channel_title == "My channel"
    _title_read(session_factory, owner, REFRESH_AFTER_DAYS + 1)
    _one_loop_run(monkeypatch, session_factory, removals=removals, google=service)  # no removals queued
    row = _account(session_factory, owner)
    assert row.channel_title == "Renamed"
    assert datetime.now(timezone.utc) - row.title_read_at < timedelta(minutes=1)
    _one_loop_run(monkeypatch, session_factory, removals=removals, google=service)
    assert fake.channel_calls == 1


@pytest.mark.parametrize("error", [GoogleUnavailableError("503"), QuotaExceededError("quota"), KeyError("id")])
def test_a_name_that_cannot_be_re_read_goes_before_30_days_and_comes_back(
    owner_client, google, session_factory, owner, monkeypatch, error,
):
    fake, service, *_ = google
    _connected(owner_client)
    fake.channel_error = error
    _title_read(session_factory, owner, DROP_AFTER_DAYS - 1)
    _one_loop_run(monkeypatch, session_factory, google=service)
    assert _account(session_factory, owner).channel_title == "My channel"
    _title_read(session_factory, owner, DROP_AFTER_DAYS + 1)
    _one_loop_run(monkeypatch, session_factory, google=service)
    status = owner_client.get("/api/google/status").json()
    assert status["connected"] and status["channel_title"] is None and not status["needs_reconnect"]
    assert _account(session_factory, owner).channel_id == "UCmine"
    fake.channel_error = None
    _one_loop_run(monkeypatch, session_factory, google=service)
    assert owner_client.get("/api/google/status").json()["channel_title"] == "My channel"


def test_invalid_grant_while_re_reading_the_name_needs_reconnect(owner_client, google, session_factory, owner, monkeypatch):
    fake, service, _, clock, _ = google
    _connected(owner_client)
    fake.channel_calls = 0
    clock.now += 3600  # the access token from connecting is over
    fake.refresh_error = InvalidGrantError("token refresh: 400 invalid_grant")
    _title_read(session_factory, owner, REFRESH_AFTER_DAYS + 1)
    _one_loop_run(monkeypatch, session_factory, google=service)
    row = _account(session_factory, owner)
    assert row.needs_reconnect and row.channel_title == "My channel" and fake.channel_calls == 0
    _title_read(session_factory, owner, DROP_AFTER_DAYS + 1)  # never reconnected: the name still goes
    _one_loop_run(monkeypatch, session_factory, google=service)
    assert _account(session_factory, owner).channel_title == ""


def test_a_stored_token_that_does_not_open_does_not_stop_the_loop(owner_client, google, session_factory, owner, monkeypatch):
    fake, *_ = google
    _connected(owner_client)
    _title_read(session_factory, owner, DROP_AFTER_DAYS + 1)
    other_key = GoogleService(fake, google_crypto.parse_key(google_crypto.new_key()))
    _one_loop_run(monkeypatch, session_factory, google=other_key)
    assert _account(session_factory, owner).channel_title == ""


def test_disconnecting_while_the_name_is_re_read_does_not_break_the_run(
    owner_client, google, session_factory, owner, monkeypatch,
):
    fake, service, _, clock, _ = google
    _connected(owner_client)
    phone, friend = add_friend(owner_client)
    _connected(phone)
    clock.now += 3600  # both need a new access token
    for profile_id in (owner, friend):
        _title_read(session_factory, profile_id, REFRESH_AFTER_DAYS + 1)
    fake.channel = GoogleChannel("UCmine", "Renamed")
    refresh = fake.refresh

    async def refresh_while_the_owner_disconnects(token):
        grant = await refresh(token)
        if fake.refreshes > 1:
            return grant
        with session_factory() as s:
            s.delete(s.get(GoogleAccount, owner))
            s.commit()
        return TokenGrant(grant.access_token, 3600, REFRESH, SCOPE)  # rotated: stored in the row that's gone

    monkeypatch.setattr(fake, "refresh", refresh_while_the_owner_disconnects)
    _one_loop_run(monkeypatch, session_factory, google=service)
    assert _account(session_factory, owner) is None
    assert _account(session_factory, friend).channel_title == "Renamed"  # the same run went on


def test_a_profile_that_switched_accounts_meanwhile_keeps_its_new_name(
    owner_client, google, session_factory, owner, monkeypatch,
):
    fake, service, *_ = google
    _connected(owner_client)
    _title_read(session_factory, owner, REFRESH_AFTER_DAYS + 1)
    fake.channel = GoogleChannel("UCother", "The other account")  # an answer for another channel than the row's
    _one_loop_run(monkeypatch, session_factory, google=service)
    assert _account(session_factory, owner).channel_title == "My channel"


def test_profiles_without_google_are_left_alone(owner_client, google, session_factory, monkeypatch):
    fake, service, *_ = google
    _one_loop_run(monkeypatch, session_factory, google=service)
    with session_factory() as s:
        assert s.exec(select(GoogleAccount)).all() == []
    assert fake.channel_calls == 0 and fake.refreshes == 0


def test_an_account_from_before_title_read_at_counts_from_connecting(tmp_path, monkeypatch):
    from sqlalchemy import create_engine, text
    from sqlmodel import Session

    import app.core.db as db

    eng = create_engine(f"sqlite:///{tmp_path}/old.db")
    now = datetime.now(timezone.utc)
    with eng.begin() as c:
        c.execute(text(
            "CREATE TABLE googleaccount (profile_id INTEGER PRIMARY KEY, channel_id VARCHAR NOT NULL, "
            "channel_title VARCHAR NOT NULL, refresh_token_enc VARCHAR NOT NULL, scopes VARCHAR NOT NULL, "
            "connected_at DATETIME NOT NULL, needs_reconnect BOOLEAN NOT NULL, last_error VARCHAR)"))
        for profile_id, days in ((1, DROP_AFTER_DAYS + 1), (2, DROP_AFTER_DAYS - 1)):
            c.execute(text("INSERT INTO googleaccount VALUES (:p, 'UCx', 'A channel', 'x', 'x', :at, 0, NULL)"),
                      {"p": profile_id, "at": (now - timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S.%f")})
    monkeypatch.setattr(db, "engine", eng)
    db.init_db()
    _one_loop_run(monkeypatch, lambda: Session(eng))  # Google's settings taken out: old names go too
    with Session(eng) as s:
        assert [a.channel_title for a in s.exec(select(GoogleAccount).order_by(GoogleAccount.profile_id))] == ["", "A channel"]
