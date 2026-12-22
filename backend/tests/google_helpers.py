"""A fake YouTubeAccountPort (never the real Google) and an app wired to it."""

import asyncio
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient

import app.container as container
import app.tube.google_routes as google_routes
import app.tube.library_routes as library_routes
import app.tube.routes as tube_routes
import app.tube.views as views
from app.container import tube_service
from app.main import app
from app.tube import google_crypto
from app.tube.google_playlists import GooglePlaylists
from app.tube.google_ports import SCOPE, GoogleChannel, InvalidGrantError, OwnPlaylist, OwnPlaylistItem, RemoteItem, TokenGrant
from app.tube.google_batches import PlaylistBatches
from app.tube.google_removals import PlaylistRemovals
from app.tube.google_service import GoogleService
from app.tube.ports import VideoCard
from app.tube.worker import FeedRefreshLoop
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
        # Reading the account's own playlists.
        self.playlists: list[OwnPlaylist] = []
        self.entries: dict[str, list[OwnPlaylistItem]] = {}
        self.durations: dict[str, int | None] = {}
        self.read_error: Exception | None = None
        self.mine_calls = 0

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

    async def list_my_playlists(self, access_token):
        self.mine_calls += 1
        if self.read_error:
            raise self.read_error
        return list(self.playlists)

    async def list_playlist_items(self, access_token, playlist_id, limit):
        if self.read_error:
            raise self.read_error
        return self.entries[playlist_id][:limit]

    async def video_durations(self, access_token, video_ids):
        return {v: self.durations[v] for v in video_ids if v in self.durations}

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
    removals = PlaylistRemovals(service, session_factory, tube_service.forget_playlist)
    batches = PlaylistBatches(service, removals)
    playlists = GooglePlaylists(service, clock=clock)
    spawned = []
    monkeypatch.setattr(removals, "_spawn", lambda coro: (spawned.append(1), coro.close()))
    monkeypatch.setattr(container.playlist_library, "_google", playlists)
    for module in (container, google_routes, library_routes, tube_routes, views):
        monkeypatch.setattr(module, "google_service", service, raising=False)
        monkeypatch.setattr(module, "playlist_removals", removals, raising=False)
        monkeypatch.setattr(module, "google_playlists", playlists, raising=False)
        monkeypatch.setattr(module, "playlist_batches", batches, raising=False)
    return fake, service, removals, clock, spawned


def start_connect(client: TestClient) -> tuple[str, str]:
    url = client.post("/api/google/connect").json()["url"]
    q = parse_qs(urlparse(url).query)
    return q["state"][0], q["code_challenge"][0]


def callback(state: str, code: str = "good-code", client: TestClient | None = None, **extra) -> str:
    r = (client or TestClient(app)).get("/api/google/callback", params={"code": code, "state": state, **extra},
                                        follow_redirects=False)
    assert r.status_code == 302, r.text
    return r.headers["location"]


def connected(client: TestClient) -> None:
    state, _ = start_connect(client)
    assert callback(state) == "/settings?google=connected"


def follow(client, *playlists):
    tube_service._source.playlist_videos = [VideoCard(VID, "Big Buck Bunny"), VideoCard("bbbbbbbbbbb", "Second")]
    for p in playlists:
        assert client.put(f"/api/tube/playlists/{p}/follow").status_code == 200


def one_loop_run(monkeypatch, session_factory, **google):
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
