"""Installed extensions (app/extensions.py): each thing one registers is wired, and a broken
one is skipped whole. Entry points are faked; the extension is tests/example_extension.py."""

import asyncio
import logging
import re
from dataclasses import replace
from importlib.metadata import EntryPoint

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import inspect
from sqlmodel import Session, create_engine, select

import app.container as container
import app.core.db as db
import app.extensions as extensions
import app.stream.routes as stream_routes
import app.tube.worker as worker
from app.auth.models import Profile
from app.core import secrets
from app.core.config import Settings
from app.core.db import get_session
from app.core.image_hosts import ImageHosts
from app.extensions import ExtensionContext, ExtensionHost, load_extensions
from app.main import app as real_app
from app.inbox.links import Links
from app.stream.ports import Claimant, OutputFormat, ResolvedInput, StreamRequest, StreamSpec, UnknownSourceError, Viewer
from app.stream.service import StreamService
from app.tube.worker import FeedRefreshLoop
from tests.example_extension import ExampleWatched, forget  # its table: in the fixtures' schema too
from tests.profile_helpers import KEY, add_friend, invite, join

ME = Claimant("api_key", priority=True)


class FakeTranscoder:
    def __init__(self):
        self.specs = []

    async def stream(self, spec):
        self.specs.append(spec)
        yield b"ts"


class Quiet:
    """The loop's own work, done (or failing) at once."""

    def __init__(self, fail=False):
        self.fail = fail

    async def refresh_all(self, session):
        if self.fail:
            raise RuntimeError("no network")

    def prune_images(self):
        pass


class NoYouTube:
    async def resolve(self, url):
        return None


@pytest.fixture
def host(session_factory):
    streams = StreamService(FakeTranscoder(), max_concurrent=2, resolvers={"youtube": object()})
    loop = FeedRefreshLoop(Quiet(), Quiet(), Quiet(), session_factory, interval_seconds=0)
    return ExtensionHost(Settings(_env_file=None), streams, ImageHosts("i.ytimg.com"), loop, Links(NoYouTube()))


@pytest.fixture
def install(monkeypatch):
    """Pretend these are installed: name → "module:function"."""

    def fake(**entries: str):
        found = [EntryPoint(name, value, extensions.GROUP) for name, value in entries.items()]
        monkeypatch.setattr(extensions, "entry_points", lambda group: found if group == extensions.GROUP else [])

    return fake


EXAMPLE = "tests.example_extension:register"


def _play(streams, source):
    async def run():
        return [c async for c in streams.open(StreamRequest(source, start_seconds=5), Viewer(), OutputFormat.H264_TS, ME)]

    return asyncio.run(run())


async def _rounds(loop, monkeypatch, n=1):
    """n rounds of the refresh loop."""
    left = [n]

    async def sleep(_):
        left[0] -= 1
        if not left[0]:
            raise asyncio.CancelledError

    monkeypatch.setattr(worker.asyncio, "sleep", sleep)
    with pytest.raises(asyncio.CancelledError):
        await loop._run()


def test_nothing_installed_changes_nothing(host, install):
    install()
    app = FastAPI()
    before = app.openapi()
    assert load_extensions(app, host) == []
    app.openapi_schema = None
    assert app.openapi() == before
    # A host of its own: the app's may have a really installed extension's.
    assert host.profile_removed == [] and host.refresh_loop._steps == [] and host.links._others == []
    assert list(host.streams._resolvers) == ["youtube"]
    assert not host.image_hosts.allows("https://img.example.com/a.jpg")


def test_its_routes_are_under_api_with_the_apps_sign_in(host, install, owner_client, session_factory):
    install(example=EXAMPLE)
    app = FastAPI()
    app.dependency_overrides = real_app.dependency_overrides  # the test's database
    assert load_extensions(app, host) == ["example"]
    assert TestClient(app).post("/api/example/videos/a1/watched").status_code == 401
    assert TestClient(app, headers=KEY).post("/api/example/videos/a1/watched").json() == ["a1"]
    assert "/api/example/videos/{video_id}/watched" in app.openapi()["paths"]


def test_its_source_plays(host, install):
    install(example=EXAMPLE)
    load_extensions(FastAPI(), host)
    assert _play(host.streams, "example:a1") == [b"ts"]
    spec = host.streams._transcoder.specs[0]
    assert (spec.input_url, spec.start_seconds) == ("https://media.example.com/a1.mp4", 5)
    with pytest.raises(UnknownSourceError):
        _play(host.streams, "other:a1")


def test_a_streams_start_is_timed_in_the_log_without_its_id_or_address(host, install, caplog):
    install(example=EXAMPLE)
    load_extensions(FastAPI(), host)
    caplog.clear()

    class Slow:
        chunks = [b"1", b"2", b"3"]

        async def stream(self, spec):
            await asyncio.sleep(0.05)
            for chunk in self.chunks:
                yield chunk

    class SlowToResolve:
        async def resolve(self, *args):
            await asyncio.sleep(0.12)
            return await quick.resolve(*args)

    quick = host.streams._resolvers["example"]
    host.streams._resolvers["example"] = SlowToResolve()
    host.streams._transcoder = Slow()
    with caplog.at_level(logging.INFO):
        assert _play(host.streams, "example:a1secret") == [b"1", b"2", b"3"]
        Slow.chunks = []  # nothing came out: nothing to time
        assert _play(host.streams, "example:a1secret") == []
    [line] = [r.getMessage() for r in caplog.records if r.name == "app.stream.service"]  # once a stream, not per chunk
    found = re.fullmatch(r"stream start: example first byte (\d+\.\d\d) s after resolve, resolved in (\d+\.\d\d) s", line)
    assert found and 0.04 <= float(found[1]) < 5 and 0.11 <= float(found[2]) < 5
    assert "a1secret" not in caplog.text and "http" not in caplog.text and "media.example.com" not in caplog.text


def test_a_source_learns_the_signed_in_profile_never_one_from_the_request(host, owner_client, owner, monkeypatch):
    seen = []

    class Resolver:
        async def resolve(self, source_id, request, viewer, output):
            seen.append(viewer.profile_id)
            return ResolvedInput(StreamSpec(input_url="https://media.example.com/a1.mp4", output=output))

    class Emby:
        async def verify_user_token(self, token, user_id):
            return True

    host.streams.add_resolver("example", Resolver())
    monkeypatch.setattr(stream_routes, "stream_service", host.streams)
    monkeypatch.setattr(container.auth_service, "_emby_verifier", Emby())
    phone, friend = add_friend(owner_client)  # signed in with a device cookie
    car = TestClient(real_app)
    assert car.post("/api/auth/player-session", json={"emby_token": "good-emby-token", "emby_user_id": "u1"}).status_code == 204
    for browser in (phone, owner_client, car):
        with browser.websocket_connect(f"/api/stream/ws?source=example:a1&profile_id={owner}") as ws:
            assert ws.receive_bytes() == b"ts"
    assert friend != owner and seen == [friend, owner, None]


def test_a_link_to_its_video_can_be_sent_to_the_car(host, install):
    install(example=EXAMPLE)
    load_extensions(FastAPI(), host)
    card = asyncio.run(host.links.resolve("Look! https://videos.example.com/watch/a1?part=2"))
    assert (card.source, card.id, card.part, card.part_count) == ("example", "example:a1", 2, 12)


def test_its_resume_point_is_used_and_no_source_has_two(host, install, session_factory):
    install(example=EXAMPLE)
    load_extensions(FastAPI(), host)
    with session_factory() as s:
        s.add(ExampleWatched(profile_id=1, video_id="a1", position_seconds=90))
        s.commit()
        assert host.links.resume_position(s, 1, "example", "example:a1", None) == 90
        assert host.links.resume_position(s, 1, "other", "example:a1", None) is None
    for source in ("example", "youtube", "No Name"):
        with pytest.raises(ValueError):
            ExtensionContext("second", host).add_resume_point(source, lambda *_: None)


def test_its_image_host_is_allowed(host, install):
    install(example=EXAMPLE)
    assert not host.image_hosts.allows("https://img.example.com/a.jpg")
    load_extensions(FastAPI(), host)
    assert host.image_hosts.allows("https://img.example.com/a.jpg") and host.image_hosts.allows("https://i.ytimg.com/a.jpg")


def test_its_tables_are_created_with_the_apps(host, install, tmp_path, monkeypatch):
    install(example=EXAMPLE)
    load_extensions(FastAPI(), host)
    engine = create_engine(f"sqlite:///{tmp_path}/new.db")
    monkeypatch.setattr(db, "engine", engine)
    db.init_db()
    assert {"examplewatched", "profile"} <= set(inspect(engine).get_table_names())


async def test_refresh_steps_run_each_round_and_a_failing_one_stops_nothing(host, monkeypatch, caplog):
    ran = []

    async def broken(session):
        ran.append("broken")
        raise RuntimeError("SECRET")

    async def hangs(session):
        ran.append("hangs")
        await asyncio.Event().wait()

    async def works(session):
        assert isinstance(session, Session)
        ran.append("works")

    ctx = ExtensionContext("example", host)
    for step in (broken, hangs, works):
        ctx.add_refresh_step(step.__name__, step)
    assert host.refresh_loop._steps == []  # nothing takes effect before register returned
    ctx._apply(FastAPI())
    monkeypatch.setattr(worker, "STEP_TIMEOUT_S", 0.01)
    host.refresh_loop._library.fail = True  # the app's own round failing doesn't stop them either
    await _rounds(host.refresh_loop, monkeypatch, 2)
    assert ran == ["broken", "hangs", "works"] * 2
    assert "refresh step failed (example: broken): RuntimeError at " in caplog.text and "(example: hangs)" in caplog.text
    assert "SECRET" not in caplog.text  # type and place only, like a failure to load


def test_removing_a_profile_deletes_its_rows_only(host, install, owner_client, session_factory, monkeypatch):
    install(example=EXAMPLE)
    load_extensions(FastAPI(), host)
    monkeypatch.setattr(container, "extension_host", host)
    _, friend = add_friend(owner_client)
    _, other = add_friend(owner_client, "Alex")
    with session_factory() as s:
        s.add_all([ExampleWatched(profile_id=friend, video_id="a1"), ExampleWatched(profile_id=other, video_id="a1")])
        s.commit()
    assert owner_client.delete(f"/api/profiles/{friend}").status_code == 204
    with session_factory() as s:
        assert [r.profile_id for r in s.exec(select(ExampleWatched))] == [other]


def test_a_profile_is_signed_out_before_the_hooks_run(host, install, owner_client, session_factory, monkeypatch):
    # Regression: a device still signed in wrote a row after the hook had deleted them, and
    # the next friend, with the same id, got it.
    phone, friend = add_friend(owner_client)
    code = invite(owner_client, friend)
    app = FastAPI()
    app.dependency_overrides = real_app.dependency_overrides
    install(example=EXAMPLE)
    load_extensions(app, host)
    answers = []

    async def slow(session, profile_id):
        await forget(session, profile_id)
        session.commit()
        late = TestClient(app, cookies=dict(phone.cookies))
        answers.append((await asyncio.to_thread(late.post, "/api/example/videos/late/watched")).status_code)
        join(TestClient(real_app), code, status=404)  # the invite is gone too

    host.profile_removed[:] = [("example", slow)]
    monkeypatch.setattr(container, "extension_host", host)
    assert TestClient(app, cookies=dict(phone.cookies)).post("/api/example/videos/a1/watched").json() == ["a1"]
    assert owner_client.delete(f"/api/profiles/{friend}").status_code == 204
    assert answers == [401]
    _, next_friend = add_friend(owner_client, "Alex")
    assert next_friend == friend  # the id is used again
    with session_factory() as s:
        assert s.exec(select(ExampleWatched)).all() == []


async def _hangs(session, profile_id):
    await asyncio.Event().wait()


async def _breaks(session, profile_id):
    raise RuntimeError("SECRET")


def test_all_removal_hooks_together_have_a_limit_too(host, owner_client, monkeypatch):
    """Each within its own limit, but the owner's request has to end before the proxy's 60 s."""
    async def slow(session, profile_id):
        await asyncio.sleep(0.06)

    host.profile_removed.extend([("one", slow), ("two", slow), ("three", slow)])
    monkeypatch.setattr(container, "extension_host", host)
    monkeypatch.setattr(extensions, "HOOKS_TIMEOUT_S", 0.1)
    _, friend = add_friend(owner_client)
    r = owner_client.delete(f"/api/profiles/{friend}")
    assert r.status_code == 503 and "“two”" in r.json()["detail"]


@pytest.mark.parametrize("hook", [_breaks, _hangs])
def test_a_failing_removal_hook_keeps_the_profile_signed_out_to_try_again(host, owner_client, monkeypatch, caplog, hook):
    ran = []

    async def first(session, profile_id):
        ran.append(profile_id)

    host.profile_removed.extend([("first", first), ("example", hook)])
    monkeypatch.setattr(container, "extension_host", host)
    monkeypatch.setattr(extensions, "HOOK_TIMEOUT_S", 0.05)
    phone, friend = add_friend(owner_client)
    r = owner_client.delete(f"/api/profiles/{friend}")
    assert r.status_code == 503 and "“example” couldn't delete" in r.json()["detail"]
    assert friend in [p["id"] for p in owner_client.get("/api/profiles").json()]
    assert phone.get("/api/tube/history").status_code == 401
    assert "the extension example couldn't delete its data: " in caplog.text
    assert "SECRET" not in caplog.text and "SECRET" not in r.text
    host.profile_removed.pop()
    assert owner_client.delete(f"/api/profiles/{friend}").status_code == 204
    assert ran == [friend, friend]  # so a hook has to be safe to run twice


def register_then_fail(ctx):
    ctx.add_resolver("half", object())
    ctx.add_image_hosts("half.example.com")
    raise RuntimeError("password=SECRET")


def register_youtube(ctx):
    ctx.add_resolver("youtube", object())


def test_a_failing_extension_is_skipped_whole_and_the_others_load(host, install, caplog):
    caplog.set_level(logging.INFO)
    install(
        zzz=EXAMPLE, half="tests.test_extensions:register_then_fail", missing="no_such_package:register",
        taken="tests.test_extensions:register_youtube",
    )
    assert load_extensions(FastAPI(), host) == ["zzz"]
    assert not host.streams.has_source("half") and not host.image_hosts.allows("https://half.example.com/a.jpg")
    lines = [r.getMessage() for r in caplog.records if r.name == "app.extensions"]
    assert [line.split(":")[0] for line in lines] == [
        "extension half failed to load and is skipped", "extension missing failed to load and is skipped",
        "extension taken failed to load and is skipped", "extension zzz (no version) loaded",
    ]
    assert "RuntimeError at" in lines[0] and "test_extensions.py" in lines[0]  # where, never what it said
    assert "SECRET" not in caplog.text


TABLE = """
from sqlmodel import Field, Relationship, SQLModel

class {name}(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    {column}

def register(ctx):
    ctx.add_resolver("bad", object())
    {then}
"""
MISSING_FK = 'other_id: int = Field(foreign_key="nosuchtable.id")'


@pytest.mark.parametrize(("name", "column", "then"), [
    ("BadFkAndFails", MISSING_FK, "raise RuntimeError"),  # regression: skipped, then init_db failed
    ("BadFk", MISSING_FK, "pass"),
    ("BadLink", 'others: list["NoSuchClass"] = Relationship()', "pass"),  # would fail every query
    ("BadLinkAndFails", 'others: list["NoSuchClass"] = Relationship()', "raise RuntimeError"),
    ("Video", "", "pass"),  # a removed table's name: init_db drops it at every start
    ("Exits", "", "raise SystemExit(1)"),
])
def test_a_skipped_extensions_tables_are_not_in_the_apps_way(host, install, tmp_path, monkeypatch, name, column, then):
    module = f"extension_{name.lower()}"
    (tmp_path / f"{module}.py").write_text(TABLE.format(name=name, column=column, then=then))
    monkeypatch.syspath_prepend(tmp_path)
    install(bad=f"{module}:register", good=EXAMPLE)
    assert load_extensions(FastAPI(), host) == ["good"]
    assert not host.streams.has_source("bad")
    engine = create_engine(f"sqlite:///{tmp_path}/new.db")
    monkeypatch.setattr(db, "engine", engine)
    db.init_db()
    tables = set(inspect(engine).get_table_names())
    assert name.lower() not in tables and "examplewatched" in tables
    with Session(engine) as s:  # the app's own queries work
        assert s.exec(select(Profile)).one().is_owner


def test_two_extensions_cant_have_the_same_kind(host, install):
    install(one=EXAMPLE, two=EXAMPLE)
    assert load_extensions(FastAPI(), host) == ["one"]


@pytest.mark.parametrize("kind", ["youtube", "test", "", "a:b", "Example"])
def test_a_kind_that_exists_or_is_no_name_is_refused(host, kind):
    with pytest.raises(ValueError):
        ExtensionContext("x", host).add_resolver(kind, object())


def test_a_bad_image_host_is_refused(host):
    with pytest.raises(ValueError):
        ExtensionContext("x", host).add_image_hosts("*")


def test_the_secrets_key_is_for_reading(host):
    assert ExtensionContext("x", host).secrets_key is None
    key = secrets.new_key()
    set_ = replace(host, settings=Settings(_env_file=None, token_key=key))
    assert ExtensionContext("x", set_).secrets_key == secrets.parse_key(key)
