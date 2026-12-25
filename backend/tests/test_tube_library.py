import asyncio

import pytest

from app.core.image_hosts import ImageHosts
from app.tube import library as library_module
from sqlmodel import select

from app.tube.history import TubeHistory
from app.tube.library import TubeLibrary
from app.tube.models import Channel, FeedVideo
from app.tube.ports import TubeUnavailableError
from app.tube.ports import VideoCard
from app.tube.service import TubeService
from tests.test_tube_service import VID, FakeSource, FakeWeb


@pytest.fixture(autouse=True)
def _no_retry_wait(monkeypatch):
    monkeypatch.setattr(library_module, "RSS_RETRY_DELAYS_S", (0, 0, 0))


def _lib(tmp_path, web=None):
    return TubeLibrary(TubeService(FakeSource(), web or FakeWeb(), tmp_path, ImageHosts()))


def test_follow_fills_the_feed_with_dates_and_durations_and_unfollow_clears_it(tmp_path, session_factory):
    lib = _lib(tmp_path)
    with session_factory() as s:
        row = asyncio.run(lib.follow(s, 1, "@BlenderOfficial"))
        assert row.channel_id == "UCSMOQeBJ2RAnuFungnQOxLg"  # the real id, not the handle
        feed = lib.feed(s, 1, 10)
        assert [(f.video_id, f.duration_seconds, f.channel_name) for f in feed] == [(VID, 635, "Blender")]
        lib.unfollow(s, 1, row.channel_id)
        assert lib.feed(s, 1, 10) == [] and lib.followed(s, 1) == []


def test_progress_resumes_until_the_last_30_seconds(session_factory):
    h = TubeHistory()
    card = VideoCard(VID, "BBB", duration_seconds=635)
    with session_factory() as s:
        h.record_progress(s, 1, card, 5, None)
        assert h.continue_watching(s, 1, 10) == []  # barely started
        h.record_progress(s, 1, card, 300, None)
        assert h.resume_position(s, 1, VID) == 300 and len(h.continue_watching(s, 1, 10)) == 1
        h.record_progress(s, 1, card, 610, None)
        assert h.resume_position(s, 1, VID) is None and h.continue_watching(s, 1, 10) == []
        assert h.history(s, 1)[0].finished


@pytest.mark.parametrize(("duration", "position", "finished"), [
    (20, 0, False), (20, 3, False), (20, 17, False), (20, 18, True), (20, 20, True),  # a clip: its last tenth
    (31, 1, False), (60, 30, False), (60, 54, True), (299, 269, False), (299, 269.2, True),
    (300, 269, False), (300, 270, True), (600, 569, False), (600, 571, True), (7200, 7169, False), (7200, 7170, True),
    (None, 100, False), (0, 0, False),
])
def test_watched_is_the_last_30_seconds_or_the_last_tenth_of_a_short_one(session_factory, duration, position, finished):
    """Regression: a clip of 30 s or less was watched at its first progress report."""
    with session_factory() as s:
        row = TubeHistory().record_progress(s, 1, VideoCard(VID, "Clip", duration_seconds=duration), position, None)
        assert row.finished is finished


def test_a_short_clip_is_in_continue_watching_until_it_is_watched(session_factory):
    h, card = TubeHistory(), VideoCard(VID, "Clip", duration_seconds=25)
    with session_factory() as s:
        h.record_progress(s, 1, card, 12, None)
        assert h.resume_position(s, 1, VID) == 12 and len(h.continue_watching(s, 1, 10)) == 1
        h.record_progress(s, 1, card, 23, None)
        assert h.resume_position(s, 1, VID) is None and h.continue_watching(s, 1, 10) == []


def test_two_profiles_share_a_channel_feed_until_neither_follows(tmp_path, session_factory):
    lib = _lib(tmp_path)
    with session_factory() as s:
        asyncio.run(lib.follow(s, 1, "UCSMOQeBJ2RAnuFungnQOxLg"))
        asyncio.run(lib.follow(s, 2, "UCSMOQeBJ2RAnuFungnQOxLg"))
        assert lib.feed(s, 3, 10) == []  # a profile that follows nothing
        lib.unfollow(s, 1, "UCSMOQeBJ2RAnuFungnQOxLg")
        assert lib.feed(s, 1, 10) == [] and len(lib.feed(s, 2, 10)) == 1  # still followed by 2
        lib.unfollow(s, 2, "UCSMOQeBJ2RAnuFungnQOxLg")
        assert s.exec(select(FeedVideo)).all() == [] and s.exec(select(Channel)).all() == []


def test_a_failing_rss_feed_falls_back_to_the_channel_list_and_dates_follow_later(tmp_path, session_factory):
    class FlakyWeb(FakeWeb):
        down = True
        calls = 0

        async def channel_feed(self, channel_id):
            self.calls += 1
            if self.down:
                raise TubeUnavailableError("HTTP 500")
            return await super().channel_feed(channel_id)

    web = FlakyWeb()
    lib = _lib(tmp_path, web)
    with session_factory() as s:
        row = asyncio.run(lib.follow(s, 1, "UCSMOQeBJ2RAnuFungnQOxLg"))
        assert web.calls == 3  # retried
        feed = lib.feed(s, 1, 10)
        assert [(f.video_id, f.published_at) for f in feed] == [(VID, None)]  # there, date unknown
        assert "no publish dates" in row.last_error
        web.down = False
        asyncio.run(lib.refresh_channel(s, row))
        assert lib.feed(s, 1, 10)[0].published_at is not None and row.last_error is None


def test_continue_watching_is_recent_unhidden_and_newest_first(session_factory):
    from datetime import timedelta

    from app.tube.models import ProfileWatched, utcnow

    h = TubeHistory()
    now = utcnow()
    with session_factory() as s:
        for i in range(8):  # one a day, the newest first
            s.add(ProfileWatched(profile_id=1, video_id=f"v{i:010d}", title=str(i), position_seconds=100,
                                 watched_at=now - timedelta(days=i)))
        s.add(ProfileWatched(profile_id=1, video_id="old00000000", title="old", position_seconds=100,
                             watched_at=now - timedelta(days=15)))
        s.add(ProfileWatched(profile_id=1, video_id="early000000", title="early", position_seconds=10, watched_at=now))
        s.commit()
        shelf = [w.video_id for w in h.continue_watching(s, 1, 6)]
        assert shelf == [f"v{i:010d}" for i in range(6)]  # the limit; older than 14 days and ≤ 10 s never
        assert "old00000000" not in [w.video_id for w in h.continue_watching(s, 1, 50)]


def test_hiding_takes_a_video_off_continue_watching_until_it_is_played_again(session_factory):
    h = TubeHistory()
    card = VideoCard(VID, "BBB", duration_seconds=635)
    with session_factory() as s:
        h.record_progress(s, 1, card, 300, None)
        h.hide(s, 1, VID)
        h.hide(s, 1, VID)  # idempotent
        h.hide(s, 1, "unknown0000")  # nothing to hide: no error
        assert h.continue_watching(s, 1, 6) == [] and len(h.history(s, 1)) == 1  # still in the history
        h.record_progress(s, 1, card, 310, None)
        assert [w.video_id for w in h.continue_watching(s, 1, 6)] == [VID]
