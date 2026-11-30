import asyncio
import time
from datetime import datetime, timezone

import app.tube.inbox_routes as inbox_routes
from app.tube.inbox import INBOX_SIZE, Inbox, cursor_of
from app.tube.ports import VideoCard
from app.tube.urls import find_link
from tests.profile_helpers import add_friend
from tests.test_tube_service import VID

SHARED = f"Big Buck Bunny\nhttps://youtu.be/{VID}?si=abcdef"


def _card(i: int) -> VideoCard:
    return VideoCard(f"video{i:06d}", f"Video {i}", "UCSMOQeBJ2RAnuFungnQOxLg", "Blender", 60)


def test_a_link_is_found_in_shared_text():
    assert find_link(SHARED) == ("video", VID)
    assert find_link(f"https://www.youtube.com/watch?v={VID}") == ("video", VID)
    assert find_link("look: https://example.com/x and https://youtube.com/playlist?list=PLa1F2ddGya_-UvuAqHAksYnB0qL9yWDO6") == (
        "playlist", "PLa1F2ddGya_-UvuAqHAksYnB0qL9yWDO6",
    )
    assert find_link("nothing here") is None


def test_the_cursor_is_exact_microseconds():
    t = datetime(2026, 11, 30, 12, 0, 0, 123456, tzinfo=timezone.utc)
    assert cursor_of(t) == cursor_of(t.replace(tzinfo=None)) == 1796040000123456


def test_send_lists_newest_first_keeps_ten_and_a_resend_comes_back(session_factory):
    box = Inbox()
    with session_factory() as s:
        for i in range(INBOX_SIZE + 2):
            box.send(s, 1, _card(i))
        assert [r.video_id for r in box.items(s, 1)] == [f"video{i:06d}" for i in range(INBOX_SIZE + 1, 1, -1)]
        box.dismiss(s, 1, "video000005")
        box.dismiss(s, 1, "video000005")  # idempotent
        box.dismiss(s, 1, "unknown0000")  # nothing to dismiss: no error
        assert box.items(s, 1)[INBOX_SIZE + 1 - 5].dismissed_at is not None  # still in the row
        box.send(s, 1, _card(5))  # sent again: on top, banner again
        top = box.items(s, 1)[0]
        assert top.video_id == "video000005" and top.dismissed_at is None
        assert box.items(s, 2) == []  # another profile's inbox


def test_the_long_poll_returns_at_once_wakes_on_a_send_and_times_out(session_factory):
    async def run():
        box = Inbox()
        with session_factory() as s:
            first = box.send(s, 1, _card(1))
            assert [r.video_id for r in await box.wait(s, 1, 0, 5)] == ["video000001"]  # already there
            cursor = cursor_of(first.sent_at)

            started = time.monotonic()
            assert await box.wait(s, 1, cursor, 0.2) == []  # nothing new: times out
            assert time.monotonic() - started < 1

            other = asyncio.create_task(box.wait(s, 2, 0, 0.5))  # another profile: never woken by 1
            waiting = asyncio.create_task(box.wait(s, 1, cursor, 5))
            await asyncio.sleep(0.1)
            assert not waiting.done()
            with session_factory() as phone:
                box.send(phone, 1, _card(2))
            woken = await asyncio.wait_for(waiting, 1)
            assert [r.video_id for r in woken] == ["video000002"]
            assert await other == []

    asyncio.run(run())


def test_send_to_car_api_is_per_profile(owner_client, monkeypatch):
    phone, _ = add_friend(owner_client)
    r = phone.post("/api/tube/send", json={"url": SHARED})
    assert r.status_code == 200 and r.json()["video"]["id"] == VID and r.json()["dismissed"] is False
    channel = phone.post("/api/tube/send", json={"url": "https://www.youtube.com/@BlenderOfficial"})
    assert channel.status_code == 422 and "only a video" in channel.json()["detail"]
    assert phone.post("/api/tube/send", json={"url": "hello"}).status_code == 422

    mine = phone.get("/api/tube/inbox").json()
    assert [i["video"]["id"] for i in mine["items"]] == [VID] and mine["cursor"] > 0
    assert owner_client.get("/api/tube/inbox").json() == {"items": [], "cursor": 0}

    monkeypatch.setattr(inbox_routes, "WAIT_S", 0.1)
    assert phone.get("/api/tube/inbox/wait", params={"after": 0}).json()["items"][0]["video"]["id"] == VID
    assert phone.get("/api/tube/inbox/wait", params={"after": mine["cursor"]}).json() == {"items": [], "cursor": mine["cursor"]}
    assert owner_client.get("/api/tube/inbox/wait").json() == {"items": [], "cursor": 0}

    assert owner_client.post(f"/api/tube/inbox/{VID}/dismiss").status_code == 204  # not theirs: nothing happens
    assert phone.get("/api/tube/inbox").json()["items"][0]["dismissed"] is False
    assert phone.post(f"/api/tube/inbox/{VID}/dismiss").status_code == 204
    assert phone.get("/api/tube/inbox").json()["items"][0]["dismissed"] is True


def test_send_to_car_needs_a_signed_in_device(owner_client):
    from fastapi.testclient import TestClient

    from app.main import app

    stranger = TestClient(app)
    assert stranger.post("/api/tube/send", json={"url": SHARED}).status_code == 401
    assert stranger.get("/api/tube/inbox/wait").status_code == 401
