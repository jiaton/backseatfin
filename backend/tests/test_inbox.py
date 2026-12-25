import asyncio
import time
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from pydantic import ValidationError
from sqlalchemy import inspect, text
from sqlmodel import Session, create_engine, select

import app.container as container
import app.inbox.links as links_module
import app.inbox.routes as inbox_routes
from app.core import db
from app.inbox.links import Links, find_urls
from app.inbox.models import ProfileInbox
from app.inbox.ports import LinkCard, LinkRefusedError, LookupFailedError, NoLinkError, NotAVideoError
from app.inbox.service import INBOX_SIZE, Inbox, cursor_of
from app.tube.links import YouTubeLinks
from app.tube.ports import TubeBlockedError, VideoCard
from tests.example_extension import ExampleLinks, ExampleWatched, resume_point
from tests.profile_helpers import add_friend
from tests.test_tube_service import VID

SHARED = f"Big Buck Bunny\nhttps://youtu.be/{VID}?si=abcdef"


EXAMPLE = "https://videos.example.com/watch/a1"


def _card(i: int) -> LinkCard:
    return LinkCard(source="youtube", id=f"video{i:06d}", title=f"Video {i}", channel="Blender", duration_seconds=60)


@pytest.fixture
def example_links(monkeypatch):
    """The app with the example extension's link resolver and resume points."""
    monkeypatch.setattr(inbox_routes.links, "_others", [("example", ExampleLinks())])
    monkeypatch.setattr(inbox_routes.links, "_resume_points", {"example": ("example", resume_point)})


def test_links_are_found_in_shared_text():
    assert find_urls(SHARED) == [f"https://youtu.be/{VID}?si=abcdef"]
    assert find_urls("看这个（https://a.example.com/x），https://b.example.com/y复制打开") == [
        "https://a.example.com/x", "https://b.example.com/y",
    ]
    assert find_urls("https://a.example.com/x https://a.example.com/x.") == ["https://a.example.com/x"]
    assert find_urls(" videos.example.com/watch/a1 ") == [EXAMPLE]  # typed without its https://
    assert find_urls("nothing here") == find_urls("and/or this") == []


class _YouTube:
    async def resolve(self, url):
        if "playlist" in url:
            raise NotAVideoError("playlist")
        if "blocked" in url:
            raise TubeBlockedError("not a bot?")
        return _card(1) if "youtu.be" in url else None


class _Fake:
    """An extension's resolver: `answer` is a card, None, an exception or "hang"."""

    def __init__(self, answer):
        self.answer, self.asked = answer, []

    async def resolve(self, url):
        self.asked.append(url)
        if self.answer == "hang":
            await asyncio.Event().wait()
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def _resolve(text, *resolvers):
    links = Links(_YouTube())
    for i, r in enumerate(resolvers):
        links.add(f"ext{i}", r)
    return asyncio.run(links.resolve(text))


THEIRS = LinkCard(source="example", id="example:a1", title="Theirs")


def test_youtube_is_asked_first_then_the_extensions_in_order_and_the_first_card_wins():
    first, second, third = _Fake(None), _Fake(THEIRS), _Fake(THEIRS)
    assert _resolve(f"{EXAMPLE} https://youtu.be/x", first).source == "youtube"
    assert first.asked == []
    assert _resolve(f"a film {EXAMPLE} https://b.example.com/y", first, second, third) == THEIRS
    assert first.asked == [EXAMPLE, "https://b.example.com/y"]
    assert second.asked == [EXAMPLE] and third.asked == []
    # A YouTube playlist next to a video of another source.
    assert _resolve(f"https://youtube.com/playlist?list=x {EXAMPLE}", second) == THEIRS


@pytest.mark.parametrize("bad", [
    RuntimeError("SECRET"), "hang", {"id": "a1"},
    LinkCard(source="youtube", id="example:a1", title="x"), LinkCard(source="example", id="abcdefghijk", title="x"),
])
def test_a_resolver_that_fails_or_hangs_is_skipped(monkeypatch, caplog, bad):
    monkeypatch.setattr(links_module, "RESOLVER_TIMEOUT_S", 0.05)
    assert _resolve(EXAMPLE, _Fake(bad), _Fake(THEIRS)) == THEIRS
    assert "link resolver of the extension ext0 skipped: " in caplog.text
    assert "SECRET" not in caplog.text and EXAMPLE not in caplog.text
    with pytest.raises(LookupFailedError):  # not "no link": trying again may work
        _resolve(EXAMPLE, _Fake(bad), _Fake(None))


def test_why_there_is_no_video():
    with pytest.raises(NoLinkError):
        _resolve(EXAMPLE, _Fake(None))
    with pytest.raises(NoLinkError):
        _resolve("nothing here")
    with pytest.raises(NotAVideoError, match="only a video can be sent to the car, not a playlist"):
        _resolve("https://youtube.com/playlist?list=x", _Fake(None))
    with pytest.raises(NotAVideoError):
        _resolve(EXAMPLE, _Fake(NotAVideoError()))
    with pytest.raises(TubeBlockedError):  # YouTube's own: the API words it
        _resolve("https://youtu.be/blocked", _Fake(THEIRS))


def test_a_sources_own_refusal_counts_like_not_a_video():
    members = LinkRefusedError("example", "members_only")
    assert _resolve(EXAMPLE, _Fake(members), _Fake(THEIRS)) == THEIRS  # another source has the video
    with pytest.raises(LinkRefusedError, match="can't be sent"):
        _resolve(EXAMPLE, _Fake(members), _Fake(NotAVideoError()))  # the first reason
    with pytest.raises(NotAVideoError):
        _resolve(f"https://youtube.com/playlist?list=x {EXAMPLE}", _Fake(members))
    for source, code in (("example", "Members only!"), ("No Name", "members_only")):
        with pytest.raises(ValueError):
            LinkRefusedError(source, code)
    for words in ({"zh-CN": "x"}, {"zh": ""}):
        with pytest.raises(ValueError):
            LinkRefusedError("example", "members_only", words=words)


def test_a_refusals_words_by_language_else_english():
    e = LinkRefusedError("example", "members_only", "For members.", words={"zh": "仅限会员。"})
    assert [e.text(lang) for lang in ("zh", "zh-hans", "ZH", "de", "", None)] == ["仅限会员。"] * 3 + ["For members."] * 3
    assert LinkRefusedError("example", "members_only").text("zh") == "this can't be sent to the car"


@pytest.mark.parametrize("wrong", [{"id": "a/b"}, {"id": ".."}, {"id": "a b"}, {"id": ""}, {"source": "No Name"}, {"part": -1}, {"part_count": 0}])
def test_a_card_that_cant_be_an_address_is_refused(wrong):
    with pytest.raises(ValidationError):
        LinkCard(**{"source": "example", "id": "example:a1", "title": "x", **wrong})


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
    r = phone.post("/api/inbox/send", json={"url": SHARED})
    assert r.status_code == 200 and r.json()["video"]["id"] == VID and r.json()["dismissed"] is False
    channel = phone.post("/api/inbox/send", json={"url": "https://www.youtube.com/@BlenderOfficial"})
    assert channel.status_code == 422 and channel.json()["detail"] == {
        "reason": "not_video", "message": "only a video can be sent to the car, not a channel",
    }
    nothing = phone.post("/api/inbox/send", json={"url": "hello"})
    assert nothing.status_code == 422 and nothing.json()["detail"]["reason"] == "no_link"

    mine = phone.get("/api/inbox").json()
    assert [i["video"]["id"] for i in mine["items"]] == [VID] and mine["cursor"] > 0
    assert owner_client.get("/api/inbox").json() == {"items": [], "cursor": 0}

    monkeypatch.setattr(inbox_routes, "WAIT_S", 0.1)
    assert phone.get("/api/inbox/wait", params={"after": 0}).json()["items"][0]["video"]["id"] == VID
    assert phone.get("/api/inbox/wait", params={"after": mine["cursor"]}).json() == {"items": [], "cursor": mine["cursor"]}
    assert owner_client.get("/api/inbox/wait").json() == {"items": [], "cursor": 0}

    assert owner_client.post(f"/api/inbox/{VID}/dismiss").status_code == 204  # not theirs: nothing happens
    assert phone.get("/api/inbox").json()["items"][0]["dismissed"] is False
    assert phone.post(f"/api/inbox/{VID}/dismiss").status_code == 204
    assert phone.get("/api/inbox").json()["items"][0]["dismissed"] is True


def test_send_to_car_needs_a_signed_in_device(owner_client):
    from fastapi.testclient import TestClient

    from app.main import app

    stranger = TestClient(app)
    assert stranger.post("/api/inbox/send", json={"url": SHARED}).status_code == 401
    assert stranger.get("/api/inbox/wait").status_code == 401


def test_a_video_of_an_extension_is_previewed_sent_and_kept_as_it_was(owner_client, example_links):
    preview = owner_client.post("/api/inbox/resolve", json={"url": f"Look: {EXAMPLE}?part=3"}).json()
    assert preview == {
        "source": "example", "id": "example:a1", "part": 3, "part_count": 12, "title": "Example a1", "channel_id": None,
        "channel_name": "Example Channel", "duration_seconds": 600, "thumbnail_url": "https://img.example.com/a1.jpg",
        "view_count": None, "published_at": None, "is_live": False, "position_seconds": None,
    }
    assert owner_client.get("/api/inbox").json()["items"] == []  # only looked at
    sent = owner_client.post("/api/inbox/send", json={"url": f"{EXAMPLE}?part=3"}).json()
    assert sent["video"] == preview
    assert owner_client.get("/api/inbox").json()["items"] == [sent]
    # Another part of it is the same video, sent again.
    owner_client.post("/api/inbox/send", json={"url": f"{EXAMPLE}?part=4"})
    assert [i["video"]["part"] for i in owner_client.get("/api/inbox").json()["items"]] == [4]
    assert owner_client.post("/api/inbox/example:a1/dismiss").status_code == 204
    assert owner_client.get("/api/inbox").json()["items"][0]["dismissed"] is True


def test_a_refusal_of_an_extension_names_its_source_and_code(owner_client, example_links):
    for path in ("resolve", "send"):
        r = owner_client.post(f"/api/inbox/{path}", json={"url": "https://videos.example.com/members/a1"})
        assert r.status_code == 422 and r.json()["detail"] == {
            "reason": "refused", "message": "That video is for members of example.com.", "source": "example", "code": "members_only",
            "words": {"zh": "这个视频仅限 example.com 会员观看。"},
        }


def test_a_sent_video_of_an_extension_has_its_own_resume_point(owner_client, example_links, session_factory, owner, monkeypatch, caplog):
    owner_client.post("/api/inbox/send", json={"url": SHARED})
    assert owner_client.post("/api/inbox/send", json={"url": EXAMPLE}).json()["video"]["position_seconds"] is None
    with session_factory() as s:
        s.add_all([ExampleWatched(profile_id=owner, video_id="a1", position_seconds=125.5),
                   ExampleWatched(profile_id=owner + 1, video_id="a1", position_seconds=7)])
        s.commit()

    def position():
        items = owner_client.get("/api/inbox").json()["items"]
        assert [i["video"]["id"] for i in items] == ["example:a1", VID]
        return items[0]["video"]["position_seconds"]

    assert position() == 125.5  # as it is now, not when it was sent
    assert owner_client.post("/api/inbox/resolve", json={"url": EXAMPLE}).json()["position_seconds"] == 125.5

    def breaks(session, *_):
        session.exec(text("SELECT SECRET FROM nowhere"))

    for wrong in (breaks, lambda *_: float("nan"), lambda *_: -3, lambda *_: 0, lambda *_: "soon"):
        monkeypatch.setattr(inbox_routes.links, "_resume_points", {"example": ("example", wrong)})
        assert position() is None  # and the inbox is still there
    assert "resume point of the extension example skipped: OperationalError at " in caplog.text and "SECRET" not in caplog.text


def test_a_youtube_preview_has_its_views_age_and_live_badge(owner_client, monkeypatch):
    class Tube:
        async def video(self, video_id):
            published = datetime(2026, 10, 1, tzinfo=timezone.utc)
            return SimpleNamespace(card=VideoCard(video_id, "On air", view_count=1200, published_at=published, is_live=True))

    monkeypatch.setattr(inbox_routes.links, "_youtube", YouTubeLinks(Tube(), container.tube_history))
    preview = owner_client.post("/api/inbox/resolve", json={"url": SHARED}).json()
    assert (preview["view_count"], preview["published_at"], preview["is_live"]) == (1200, "2026-10-01T00:00:00Z", True)


def test_a_car_running_the_old_javascript_keeps_its_long_poll(owner_client, example_links, monkeypatch):
    """/api/tube/send and /api/tube/inbox… for one more release: YouTube's videos, as before."""
    monkeypatch.setattr(inbox_routes, "WAIT_S", 0.1)
    assert owner_client.post("/api/tube/send", json={"url": SHARED}).json()["video"]["id"] == VID
    box = owner_client.get("/api/tube/inbox").json()
    assert [i["video"]["id"] for i in box["items"]] == [VID]
    assert box["items"][0]["video"]["thumbnail_url"] == f"https://i.ytimg.com/vi/{VID}/hqdefault.jpg"
    assert owner_client.get("/api/tube/inbox/wait", params={"after": 0}).json() == box
    # It can't open another source's video: nothing to show, but the cursor moves past it,
    # or every wait would end at once.
    owner_client.post("/api/inbox/send", json={"url": EXAMPLE})
    moved = owner_client.get("/api/tube/inbox/wait", params={"after": box["cursor"]}).json()
    assert moved["items"] == [] and moved["cursor"] > box["cursor"]
    assert owner_client.get("/api/tube/inbox/wait", params={"after": moved["cursor"]}).json() == moved
    assert [i["video"]["id"] for i in owner_client.get("/api/tube/inbox").json()["items"]] == [VID]
    refused = owner_client.post("/api/tube/send", json={"url": "https://www.youtube.com/@BlenderOfficial"})
    assert refused.status_code == 422 and "only a video" in refused.json()["detail"]["message"]
    assert owner_client.post(f"/api/tube/inbox/{VID}/dismiss").status_code == 204
    assert owner_client.get("/api/inbox").json()["items"][1]["dismissed"] is True


def test_rows_from_before_other_sources_read_as_youtubes(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path}/old.db")
    with engine.begin() as c:  # the table as 1.7.4 made it
        c.execute(text(
            "CREATE TABLE profileinbox (profile_id INTEGER NOT NULL, video_id VARCHAR NOT NULL, title VARCHAR NOT NULL, "
            "channel_id VARCHAR, channel_name VARCHAR, duration_seconds INTEGER, sent_at DATETIME NOT NULL, "
            "dismissed_at DATETIME, PRIMARY KEY (profile_id, video_id))"
        ))
        c.execute(text(f"INSERT INTO profileinbox VALUES (1, '{VID}', 'Old', NULL, 'Blender', 60, '2026-11-30 12:00:00', NULL)"))
    monkeypatch.setattr(db, "engine", engine)
    db.init_db()
    db.init_db()
    assert "profileinbox" in inspect(engine).get_table_names()
    with Session(engine) as s:
        row = s.exec(select(ProfileInbox)).one()
        assert (row.video_id, row.source, row.part, row.part_count, row.title) == (VID, "youtube", None, None, "Old")
        assert inbox_routes._item(s, 1, row).video.thumbnail_url == f"https://i.ytimg.com/vi/{VID}/hqdefault.jpg"


def test_a_removed_profiles_inbox_goes(owner_client, session_factory, owner):
    phone, friend = add_friend(owner_client)
    phone.post("/api/inbox/send", json={"url": SHARED})
    owner_client.post("/api/inbox/send", json={"url": SHARED})
    assert owner_client.delete(f"/api/profiles/{friend}").status_code == 204
    with session_factory() as s:
        assert [r.profile_id for r in s.exec(select(ProfileInbox))] == [owner]
