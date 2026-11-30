import asyncio

import pytest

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
    return TubeLibrary(TubeService(FakeSource(), web or FakeWeb(), tmp_path))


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


def test_watch_later_round_trip(session_factory):
    h = TubeHistory()
    with session_factory() as s:
        h.add_later(s, 1, VideoCard(VID, "BBB"))
        h.add_later(s, 1, VideoCard(VID, "BBB"))
        assert h.is_later(s, 1, VID) and len(h.later(s, 1)) == 1
        assert not h.is_later(s, 2, VID) and h.later(s, 2) == []  # another profile's
        h.remove_later(s, 1, VID)
        assert not h.is_later(s, 1, VID)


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
