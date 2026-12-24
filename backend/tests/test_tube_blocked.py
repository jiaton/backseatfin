"""YouTube's bot check: retried for a viewer, left alone by the background, and told to the
app as 503 youtube_blocked."""

import asyncio
import logging
import threading
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import app.tube.video_loader as video_loader
from app.core.image_hosts import ImageHosts
from app.container import tube_service
from app.core.db import get_session
from app.main import app
from app.stream.ports import OutputFormat, SourceBlockedError, SourceUnavailableError, Viewer
from app.tube.models import ProfileWatched
from app.tube.ports import MediaFormat, TubeBlockedError, TubeNoFormatsError, TubeUnavailableError
from app.tube.service import TubeService
from app.tube.video_loader import ATTEMPT_CLIENTS, GIVE_UP_AFTER_S, VideoLoader
from tests.test_tube_service import VID, FakeSource, FakeWeb, _details, _request

KEY = {"X-API-Key": "test-key"}


def blocked(n: int) -> list[Exception]:
    return [TubeBlockedError("bot check") for _ in range(n)]


class Clock:
    """Time that passes only in sleep() and in each extraction (`took`)."""

    def __init__(self, took: float = 1.2):
        self.now = 1000.0
        self.took = took
        self.slept: list[float] = []

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds
        await asyncio.sleep(0)


def _loader(src: FakeSource, clock: Clock) -> VideoLoader:
    def extract(video_id, clients):
        clock.now += clock.took
        return src.video(video_id, clients)

    return VideoLoader(extract, lambda d: 60.0, clock, clock.sleep)


def _svc(tmp_path, took: float = 1.2):
    src, web, clock = FakeSource(), FakeWeb(), Clock(took)
    svc = TubeService(src, web, tmp_path / "images", ImageHosts())
    svc._videos = _loader(src, clock)
    return svc, src, web, clock


def test_a_viewer_gets_three_attempts_each_as_other_clients_within_the_cap(tmp_path, caplog):
    svc, src, _, clock = _svc(tmp_path)
    src.fail = blocked(9)
    started = clock.now
    with caplog.at_level(logging.INFO), pytest.raises(TubeBlockedError):
        asyncio.run(svc.video(VID))
    assert src.clients == list(ATTEMPT_CLIENTS) and len(set(ATTEMPT_CLIENTS)) == 3
    assert len(clock.slept) == 2 and all(1.5 <= s <= 2.5 for s in clock.slept)
    assert clock.now - started <= GIVE_UP_AFTER_S
    # One line per bot check for the deploy report, and nothing secret in it.
    lines = [r.getMessage() for r in caplog.records if "bot check" in r.getMessage()]
    assert lines == [f"bot check: video {VID} attempt {i + 1} clients {','.join(c or ('default',))}" for i, c in enumerate(ATTEMPT_CLIENTS)]


def test_slow_attempts_mean_fewer_of_them(tmp_path):
    svc, src, _, clock = _svc(tmp_path, took=2.8)
    src.fail = blocked(9)
    started = clock.now
    with pytest.raises(TubeBlockedError):
        asyncio.run(svc.video(VID))
    assert src.video_calls == 2 and clock.now - started <= GIVE_UP_AFTER_S


def test_the_second_attempt_can_succeed(tmp_path):
    svc, src, _, _ = _svc(tmp_path)
    src.fail = blocked(1)
    assert asyncio.run(svc.video(VID)).card.title == "Big Buck Bunny"
    assert src.video_calls == 2 and not svc._videos.backing_off(VID)


def test_other_errors_are_not_retried(tmp_path):
    svc, src, _, clock = _svc(tmp_path)
    src.fail = [TubeUnavailableError("Private video")]
    with pytest.raises(TubeUnavailableError, match="Private video"):
        asyncio.run(svc.video(VID))
    assert src.video_calls == 1 and clock.slept == [] and not svc._videos.backing_off(VID)


def test_another_clients_refusal_after_a_bot_check_stays_blocked(tmp_path):
    svc, src, _, _ = _svc(tmp_path)
    src.fail = [*blocked(1), TubeUnavailableError("The following content is not available on this app")]
    with pytest.raises(TubeBlockedError):
        asyncio.run(svc.video(VID))
    assert src.video_calls == 2


MUXED = [MediaFormat("18", "https://v.example.com/18", "avc1.42001E", "mp4a.40.2", 360, 640)]
NO_FORMATS = TubeNoFormatsError("[youtube] No video formats found!")


def _answers(src: FakeSource, *answers) -> None:
    """What each attempt gets: an error, a list of formats, or None for a playable video."""
    left, original = list(answers), src.video

    def video(video_id, clients=None):
        answer = left.pop(0)
        if isinstance(answer, Exception):
            src.fail = [answer]
        details = original(video_id, clients)
        return details if answer is None else replace(details, formats=answer)

    src.video = video


@pytest.mark.parametrize("unplayable", [MUXED, [], NO_FORMATS])
def test_nothing_to_play_after_a_bot_check_moves_on_to_the_next_apps(tmp_path, unplayable):
    # Regression: another app got through with only picture and sound in one, and the page
    # showed a video that couldn't start.
    svc, src, _, clock = _svc(tmp_path)
    started = clock.now
    _answers(src, *blocked(1), unplayable, None)
    details = asyncio.run(svc.video(VID))
    assert details.formats == _details(tag="3").formats
    assert src.clients == list(ATTEMPT_CLIENTS) and clock.now - started <= GIVE_UP_AFTER_S
    assert not svc._videos.backing_off(VID)


@pytest.mark.parametrize("unplayable", [MUXED, [], NO_FORMATS])
def test_nothing_to_play_on_every_attempt_after_a_bot_check_is_blocked(tmp_path, unplayable):
    svc, src, _, _ = _svc(tmp_path)
    _answers(src, *blocked(1), unplayable, unplayable)
    with pytest.raises(TubeBlockedError):
        asyncio.run(svc.video(VID))
    assert src.video_calls == 3 and svc._videos.known(VID) is None and svc._videos.backing_off(VID)


def test_nothing_to_play_without_a_bot_check_is_the_videos_own_answer(tmp_path):
    svc, src, _, clock = _svc(tmp_path)
    _answers(src, MUXED)
    assert asyncio.run(svc.video(VID)).formats == MUXED
    assert src.video_calls == 1 and clock.slept == []

    svc, src, _, clock = _svc(tmp_path)
    _answers(src, NO_FORMATS)
    with pytest.raises(TubeNoFormatsError):
        asyncio.run(svc.video(VID))
    assert src.video_calls == 1 and clock.slept == [] and not svc._videos.backing_off(VID)


def test_two_viewers_share_one_load_and_its_attempts_never_overlap(tmp_path):
    svc, src, _, _ = _svc(tmp_path)
    src.fail = blocked(9)
    running, most = 0, 0
    lock, original = threading.Lock(), src.video

    def video(video_id, clients=None):
        nonlocal running, most
        with lock:
            running += 1
            most = max(most, running)
        try:
            return original(video_id, clients)
        finally:
            with lock:
                running -= 1

    src.video = video

    async def main():
        return await asyncio.gather(svc.video(VID), svc.video(VID), return_exceptions=True)

    assert all(isinstance(e, TubeBlockedError) for e in asyncio.run(main()))
    assert src.video_calls == 3 and most == 1


def test_the_backoff_doubles_is_capped_and_ends_with_a_success(tmp_path):
    svc, src, _, clock = _svc(tmp_path)

    def blocked_for() -> float:
        src.fail = blocked(3)
        with pytest.raises(TubeBlockedError):
            asyncio.run(svc.video(VID))
        started = clock.now
        while svc._videos.backing_off(VID):
            clock.now += 60
        return round((clock.now - started) / 60)

    assert [blocked_for() for _ in range(5)] == [10, 20, 40, 60, 60]
    asyncio.run(svc.video(VID))
    svc._videos.drop(VID)
    assert blocked_for() == 10


def test_prefetch_tries_once_and_skips_a_video_that_is_backing_off(tmp_path):
    svc, src, _, clock = _svc(tmp_path)
    src.fail = blocked(9)

    async def prefetch():
        svc.prefetch(VID)
        await asyncio.gather(*(t for t in asyncio.all_tasks() if t is not asyncio.current_task()), return_exceptions=True)

    asyncio.run(prefetch())
    assert src.video_calls == 1
    for _ in range(5):  # home opened again and again (one video was extracted 6 times)
        asyncio.run(prefetch())
    assert src.video_calls == 1
    # A viewer's own Play still gets its attempts; the background tries again later.
    with pytest.raises(TubeBlockedError):
        asyncio.run(svc.video(VID))
    assert src.video_calls == 4
    clock.now += 3600
    asyncio.run(prefetch())
    assert src.video_calls == 5


def test_a_viewer_joining_a_prefetch_gets_the_viewers_attempts(tmp_path):
    svc, src, _, _ = _svc(tmp_path)
    src.fail = blocked(2)

    async def main():
        svc.prefetch(VID)
        await asyncio.sleep(0)  # the prefetch is on its way
        return await svc.video(VID)

    assert asyncio.run(main()).card.id == VID and src.video_calls == 3


def test_dead_urls_and_a_bot_check_end_as_blocked_without_a_storm(tmp_path):
    svc, src, web, _ = _svc(tmp_path)

    async def play():
        return await svc.resolve(VID, _request(), Viewer(), OutputFormat.H264_TS)

    async def main():
        details = await svc.video(VID)
        web.dead.update(f.url for f in details.formats)
        src.fail = blocked(9)
        with pytest.raises(SourceBlockedError, match="^youtube_blocked$"):
            await play()

    asyncio.run(main())
    assert src.video_calls == 1 + 3


def test_a_start_that_just_extracted_doesnt_retry_again_for_dead_urls(tmp_path):
    svc, src, web, _ = _svc(tmp_path)
    src.fail = blocked(2)
    web.dead.update(f.url for f in _details(tag="3").formats)
    original = web.url_works

    async def url_works(url):
        src.fail = blocked(9)  # from here on YouTube blocks everything
        return await original(url)

    web.url_works = url_works
    with pytest.raises(SourceBlockedError):
        asyncio.run(svc.resolve(VID, _request(), Viewer(), OutputFormat.H264_TS))
    assert src.video_calls == 3 + 1


def test_other_refusals_reach_the_stream_as_before(tmp_path):
    svc, src, _, _ = _svc(tmp_path)
    src.fail = [TubeUnavailableError("Private video")]
    with pytest.raises(SourceUnavailableError, match="Private video") as e:
        asyncio.run(svc.resolve(VID, _request(), Viewer(), OutputFormat.H264_TS))
    assert not isinstance(e.value, SourceBlockedError)


@pytest.fixture
def client(session_factory, monkeypatch):
    def override():
        with session_factory() as s:
            yield s

    async def no_sleep(seconds):
        await asyncio.sleep(0)

    src = FakeSource()
    app.dependency_overrides[get_session] = override
    monkeypatch.setattr(tube_service, "_source", src)
    monkeypatch.setattr(tube_service, "_web", FakeWeb())
    monkeypatch.setattr(
        tube_service, "_videos", VideoLoader(lambda v, c: src.video(v, c), lambda d: 60.0, sleep=no_sleep),
    )
    yield TestClient(app), src
    app.dependency_overrides.clear()


def test_the_api_answers_503_youtube_blocked_never_401_403_or_404(client):
    api, src = client
    for call in (
        lambda: api.get(f"/api/tube/videos/{VID}", headers=KEY),
        lambda: api.get(f"/api/tube/videos/{VID}/captions/sub:en", headers=KEY),
        lambda: api.post("/api/tube/send", json={"url": f"https://youtu.be/{VID}"}, headers=KEY),
        lambda: api.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 60, "duration_seconds": 635}, headers=KEY),
    ):
        src.fail = blocked(9)
        r = call()
        assert r.status_code == 503 and r.json()["detail"]["reason"] == "youtube_blocked"
        assert set(r.json()["detail"]) == {"reason", "message"}
    src.fail = []
    assert api.get(f"/api/tube/videos/{VID}", headers=KEY).status_code == 200
    src.fail = [TubeUnavailableError("Private video")]
    r = api.get("/api/tube/videos/aaaaaaaaaaa", headers=KEY)
    assert (r.status_code, r.json()["detail"]) == (404, "Private video")


def test_channels_and_playlists_say_blocked_too(client, monkeypatch):
    api, src = client

    def refuse(*args):
        raise TubeBlockedError("bot check")

    for method in ("channel", "playlist", "search"):
        monkeypatch.setattr(src, method, refuse)
    # ids no other test uses: these lists are cached by the shared service
    for path in ("channels/UCblockedblockedblocked1", "playlists/PLblockedblockedblocked", "search?q=blocked+search"):
        r = api.get(f"/api/tube/{path}", headers=KEY)
        assert r.status_code == 503 and r.json()["detail"]["reason"] == "youtube_blocked", path


def test_the_stream_closes_with_a_reason_the_player_can_word(client):
    api, src = client
    src.fail = blocked(9)
    with api.websocket_connect(f"/api/stream/ws?source=youtube:{VID}&format=h264ts&flow=1", headers=KEY) as ws:
        with pytest.raises(WebSocketDisconnect) as e:
            ws.receive_bytes()
    assert (e.value.code, e.value.reason) == (1013, "youtube_blocked")


def test_progress_while_playing_never_extracts_again_for_expired_urls(client, session_factory, owner, monkeypatch):
    api, src = client
    assert api.get(f"/api/tube/videos/{VID}", headers=KEY).status_code == 200
    now = video_loader.time.monotonic()
    monkeypatch.setattr(tube_service._videos._cache, "_clock", lambda: now + 7 * 3600)
    src.fail = blocked(9)
    for position in (60, 70, 80):
        body = {"position_seconds": position, "duration_seconds": 635}
        assert api.post(f"/api/tube/videos/{VID}/progress", json=body, headers=KEY).status_code == 204
    assert src.video_calls == 1
    with session_factory() as s:
        assert s.get(ProfileWatched, (owner, VID)).position_seconds == 80
