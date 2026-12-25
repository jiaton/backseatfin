import asyncio
import logging

from app.core.image_hosts import ImageHosts
from app.tube.models import ChannelFollow, ProfileSearch, ProfileWatched
from app.tube.ports import TubeUnavailableError, VideoCard
from app.tube.recommend import Recommender, pick
from app.tube.service import TubeService
from tests.test_tube_service import FakeSource, FakeWeb

UCX = "UCz75RVbH8q2jdBJ4SnwuZZQ"
UCY = "UCSMOQeBJ2RAnuFungnQOxLg"


def _v(i: str, live=False) -> VideoCard:
    return VideoCard(i * 11, f"video {i}", is_live=live)


def test_pick_takes_turns_and_skips_what_was_seen_live_or_repeated():
    sources = [[_v("a"), _v("b"), _v("c")], [_v("a"), _v("d", live=True), _v("e")], [_v("f")]]
    assert [c.title for c in pick(sources, {"b" * 11}, 10)] == ["video a", "video e", "video f", "video c"]
    assert len(pick(sources, set(), 2)) == 2


def test_recommends_from_often_watched_channels_and_searches_but_nothing_already_seen(tmp_path, session_factory):
    src = FakeSource()
    src.channel_videos = [_v("w"), _v("x"), _v("y")]
    src.search_videos = [_v("s"), _v("x")]
    rec = Recommender(TubeService(src, FakeWeb(), tmp_path, ImageHosts()))
    with session_factory() as s:
        for vid in ("1", "2"):  # watched the same channel twice
            s.add(ProfileWatched(profile_id=1, video_id=vid * 11, title=vid, channel_id=UCX, position_seconds=100))
        s.add(ProfileWatched(profile_id=1, video_id="w" * 11, title="w", channel_id=UCX))
        rec.record_search(s, 1, "  Blender   Open movie ")
        rec.record_search(s, 1, "blender open movie")  # twice: an interest
        assert s.get(ProfileSearch, (1, "blender open movie")).count == 2
        out = asyncio.run(rec.recommendations(s, 1))
    assert [c.id for c in out] == ["x" * 11, "s" * 11, "y" * 11]  # not watched "w", "x" once


def test_followed_channels_contribute_their_older_videos(tmp_path, session_factory):
    src = FakeSource()
    src.channel_videos = [_v(c) for c in "abcdefg"]  # the newest five are in the feed already
    rec = Recommender(TubeService(src, FakeWeb(), tmp_path, ImageHosts()))
    with session_factory() as s:
        s.add(ChannelFollow(profile_id=1, channel_id=UCY))
        s.commit()
        assert [c.title for c in asyncio.run(rec.recommendations(s, 1))] == ["video f", "video g"]


def test_early_on_the_channels_watched_last_fill_in(tmp_path, session_factory):
    src = FakeSource()
    src.channel_videos = [_v("n"), _v("m")]
    rec = Recommender(TubeService(src, FakeWeb(), tmp_path, ImageHosts()))
    with session_factory() as s:
        s.add(ProfileWatched(profile_id=1, video_id="o" * 11, title="once", channel_id=UCX))  # one watch only
        s.commit()
        assert [c.title for c in asyncio.run(rec.recommendations(s, 1))] == ["video n", "video m"]


def test_a_one_off_or_old_search_is_not_an_interest(tmp_path, session_factory):
    from datetime import timedelta

    from app.tube.models import utcnow

    src = FakeSource()
    src.search_videos = [_v("s")]
    src.channel_videos = []
    rec = Recommender(TubeService(src, FakeWeb(), tmp_path, ImageHosts()))
    with session_factory() as s:
        rec.record_search(s, 1, "big buck bunny")  # once
        s.add(ProfileSearch(profile_id=1, query="old interest", count=5, last_at=utcnow() - timedelta(days=40)))
        s.commit()
        assert asyncio.run(rec.recommendations(s, 1)) == []


def test_recommendations_come_from_the_profiles_own_watches_and_searches_and_no_one_elses(tmp_path, session_factory):
    from datetime import timedelta

    from app.tube.models import utcnow
    from app.tube.recommend import read_inputs

    src = FakeSource()
    src.channel_videos = [_v("c"), _v("d")]  # what the often-watched channel has
    src.search_videos = [_v("s"), _v("t")]  # what the repeated search finds
    rec = Recommender(TubeService(src, FakeWeb(), tmp_path, ImageHosts()))
    with session_factory() as s:
        for vid in ("1", "2"):  # profile 1 watched an unfollowed channel twice…
            s.add(ProfileWatched(profile_id=1, video_id=vid * 11, title=vid, channel_id=UCX, position_seconds=100))
        # …and searched the same thing twice within 30 days
        s.add(ProfileSearch(profile_id=1, query="open movie", count=2, last_at=utcnow() - timedelta(days=3)))
        s.commit()

        mine = read_inputs(s, 1)
        assert mine.often == [UCX] and mine.searches == ["open movie"]
        assert [c.id for c in asyncio.run(rec.recommendations(s, 1))] == ["c" * 11, "s" * 11, "d" * 11, "t" * 11]

        theirs = read_inputs(s, 2)  # a profile with no rows
        assert theirs.often == [] and theirs.searches == [] and theirs.followed == []
        assert asyncio.run(rec.recommendations(s, 2)) == []


def test_a_failing_search_is_logged_without_its_words(tmp_path, session_factory, caplog):
    src = FakeSource()

    def fails(query, *_):
        raise TubeUnavailableError(f"[youtube:search] {query}: no results page")

    src.search = fails
    rec = Recommender(TubeService(src, FakeWeb(), tmp_path, ImageHosts()))
    with session_factory() as s, caplog.at_level(logging.INFO):
        for _ in range(2):
            rec.record_search(s, 1, "something private")
        assert asyncio.run(rec.recommendations(s, 1)) == []
    assert "recommend: a search failed: TubeUnavailableError" in caplog.text
    assert "private" not in caplog.text


def test_a_failing_channel_is_logged_without_which(tmp_path, session_factory, caplog):
    src = FakeSource()

    def fails(*_):
        raise TubeUnavailableError(f"[youtube:tab] {UCX}: gone")

    src.channel = fails
    rec = Recommender(TubeService(src, FakeWeb(), tmp_path, ImageHosts()))
    with session_factory() as s, caplog.at_level(logging.INFO):
        s.add(ProfileWatched(profile_id=1, video_id="o" * 11, title="once", channel_id=UCX))
        s.commit()
        assert asyncio.run(rec.recommendations(s, 1)) == []
    assert "recommend: a channel failed: TubeUnavailableError" in caplog.text
    assert UCX not in caplog.text
