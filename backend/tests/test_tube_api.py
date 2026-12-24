import pytest
from fastapi.testclient import TestClient

from app.container import tube_service
from app.core.db import get_session
from app.main import app
from app.tube.models import ProfileWatched
from tests.test_tube_service import VID, FakeSource, FakeWeb

KEY = {"X-API-Key": "test-key"}


@pytest.fixture
def client(session_factory, monkeypatch):
    def override():
        with session_factory() as s:
            yield s

    app.dependency_overrides[get_session] = override
    monkeypatch.setattr(tube_service, "_source", FakeSource())
    monkeypatch.setattr(tube_service, "_web", FakeWeb())
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_home_with_a_video_to_continue_prefetches_it_without_failing(client, session_factory, owner):
    # Regression: home ran in a worker thread, where starting the prefetch task raised.
    with session_factory() as s:
        s.add(ProfileWatched(profile_id=owner, video_id=VID, title="BBB", duration_seconds=635, position_seconds=100))
        s.commit()
    r = client.get("/api/tube/home", headers=KEY)
    assert r.status_code == 200
    assert [v["id"] for v in r.json()["continue_watching"]] == [VID]


def test_tube_routes_need_a_signed_in_device(client):
    assert client.get("/api/tube/home").status_code == 401
    assert client.get("/api/tube/link", params={"url": "https://youtu.be/aqz-KE-bpKQ"}, headers=KEY).json() == {"kind": "video", "id": VID}


def test_home_never_recommends_what_another_row_shows(client, session_factory, monkeypatch, owner):
    from app.container import recommender
    from app.tube.ports import VideoCard

    async def fixed(session, profile_id):
        return [VideoCard(VID, "BBB"), VideoCard("zzzzzzzzzzz", "Something new")]

    monkeypatch.setattr(recommender, "recommendations", fixed)
    with session_factory() as s:
        s.add(ProfileWatched(profile_id=owner, video_id=VID, title="BBB", duration_seconds=635, position_seconds=100))
        s.commit()
    body = client.get("/api/tube/home", headers=KEY).json()
    assert [v["id"] for v in body["recommended"]] == ["zzzzzzzzzzz"]


def test_next_follows_a_followed_playlist_row(client, session_factory, owner):
    import asyncio

    from app.container import playlist_library

    with session_factory() as s:
        asyncio.run(playlist_library.follow(s, owner, "PLa1F2ddGya_-UvuAqHAksYnB0qL9yWDO6"))
    nxt = lambda lst, after: client.get("/api/tube/next", params={"list": lst, "after": after}, headers=KEY)
    # the home row is newest added first: "Second added", then "First added"
    assert nxt("shelf:PLa1F2ddGya_-UvuAqHAksYnB0qL9yWDO6", "bbbbbbbbbbb").json()["id"] == "aaaaaaaaaaa"
    assert nxt("playlist:PLa1F2ddGya_-UvuAqHAksYnB0qL9yWDO6", "aaaaaaaaaaa").json()["id"] == "bbbbbbbbbbb"  # YouTube's order
    assert nxt("nonsense", "aaaaaaaaaaa").status_code == 422


def test_the_local_watch_later_is_gone_and_its_old_links_still_play(client, owner):
    assert client.put(f"/api/tube/later/{VID}", headers=KEY).status_code == 404
    assert client.delete(f"/api/tube/later/{VID}", headers=KEY).status_code == 404
    assert "later" not in client.get("/api/tube/home", headers=KEY).json()
    r = client.get(f"/api/tube/videos/{VID}", params={"list": "later"}, headers=KEY)
    assert r.status_code == 200 and "later" not in r.json()
    r = client.get("/api/tube/next", params={"list": "later", "after": VID}, headers=KEY)
    assert r.status_code == 200 and r.json() is None


def test_hide_from_continue_watching_is_per_profile_and_idempotent(client, session_factory, owner):
    with session_factory() as s:
        s.add(ProfileWatched(profile_id=owner, video_id=VID, title="BBB", duration_seconds=635, position_seconds=100))
        s.commit()
    assert client.post(f"/api/tube/history/{VID}/hide", headers=KEY).status_code == 204
    assert client.post(f"/api/tube/history/{VID}/hide", headers=KEY).status_code == 204
    assert client.get("/api/tube/home", headers=KEY).json()["continue_watching"] == []
    assert [v["id"] for v in client.get("/api/tube/history", headers=KEY).json()] == [VID]
    client.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 120}, headers=KEY)
    assert [v["id"] for v in client.get("/api/tube/home", headers=KEY).json()["continue_watching"]] == [VID]


def test_a_video_says_which_h264_sizes_a_stream_picks_from(client):
    # The player words each quality level with the size it will really get: HLS first.
    sizes = client.get(f"/api/tube/videos/{VID}", headers=KEY).json()["stream_sizes"]
    assert sizes == [{"width": 1280, "height": 720, "kbps": None}]


def test_an_image_url_with_a_control_character_is_refused_not_an_error(client):
    r = client.get("/api/tube/image", params={"u": "https://i.ytimg.com/vi/a\tb.jpg"}, headers=KEY)
    assert r.status_code == client.get("/api/tube/image", params={"u": "https://192.168.1.1/x.jpg"}, headers=KEY).status_code
    assert 400 <= r.status_code < 500 and r.status_code not in (401, 403)


async def test_a_url_httpx_refuses_is_a_failed_image():
    from app.tube.ports import TubeUnavailableError
    from app.tube.web_adapter import HttpTubeWeb

    with pytest.raises(TubeUnavailableError):
        await HttpTubeWeb().fetch_image("https://i.ytimg.com/a\tb.jpg")
