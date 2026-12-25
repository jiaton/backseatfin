"""Loading ffmpeg before the first play: with small scripts in place of the real one."""

import asyncio
import logging
import os
import time

import pytest

import app.main as main
import app.stream.adapter as adapter
from app.container import feed_refresh_loop, transcoder
from app.stream.adapter import FfmpegTranscoder


@pytest.fixture
def fake(tmp_path, monkeypatch):
    """fake(name, script): a program that notes its arguments, then runs the script."""
    monkeypatch.setenv("PATH", f"{tmp_path}:{os.environ['PATH']}")

    def make(name="ffmpeg", script=""):
        path = tmp_path / name
        path.write_text(f'#!/bin/sh\necho "{name} $*" >> {tmp_path}/calls\n{script}\n')
        path.chmod(0o755)
        return str(path)

    make.calls = lambda: (tmp_path / "calls").read_text().splitlines() if (tmp_path / "calls").exists() else []
    return make


@pytest.fixture
def lines(caplog):
    caplog.set_level(logging.INFO, logger=adapter.__name__)
    return lambda: [(r.levelname, r.getMessage()) for r in caplog.records if r.name == adapter.__name__]


async def test_each_ffmpeg_is_started_once_and_the_seconds_are_logged(fake, lines):
    fake()
    await FfmpegTranscoder(hdr_ffmpeg=fake("hdr-ffmpeg")).warm_up()
    assert fake.calls() == ["ffmpeg -version", "hdr-ffmpeg -version"]
    ((level, line),) = lines()
    assert level == "INFO" and "ffmpeg 0." in line and "the HDR ffmpeg 0." in line


async def test_without_an_hdr_ffmpeg_only_the_one_is_started(fake):
    fake()
    await FfmpegTranscoder().warm_up()
    assert fake.calls() == ["ffmpeg -version"]


async def test_a_repeat_is_only_logged_when_it_had_gone_cold(fake, lines, monkeypatch):
    fake()
    t = FfmpegTranscoder()
    monkeypatch.setattr(adapter, "COLD_S", 60)
    await t.warm_up()
    await t.warm_up()
    assert len(fake.calls()) == 2 and len(lines()) == 1
    monkeypatch.setattr(adapter, "COLD_S", 0)
    await t.warm_up()
    assert len(lines()) == 2


@pytest.mark.parametrize("start", [1, 2])
async def test_the_apps_own_can_be_waited_for_in_every_test(fake, start):
    """Regression: its lock belongs to the first event loop in which one waits for another (the
    start's and the refresh loop's, on a slow machine), and each test has a loop of its own."""
    fake(script="sleep 0.1")
    await asyncio.gather(transcoder.warm_up(), transcoder.warm_up())
    assert len(fake.calls()) >= 2


async def test_it_runs_at_low_priority(fake, tmp_path):
    fake(script=f"nice > {tmp_path}/priority")
    await FfmpegTranscoder().warm_up()
    assert (tmp_path / "priority").read_text().strip() == "19"


@pytest.mark.parametrize("tools", [True, False])
async def test_a_missing_ffmpeg_changes_nothing(fake, lines, monkeypatch, tools):
    if not tools:  # no nice or ionice either
        monkeypatch.setattr(adapter.shutil, "which", lambda name: None)
    t = FfmpegTranscoder(hdr_ffmpeg="/nowhere/secret/ffmpeg")
    fake()
    await t.warm_up()
    warnings = [line for level, line in lines() if level == "WARNING"]
    assert warnings == ["loading the HDR ffmpeg failed: " + ("exit code 127" if tools else "FileNotFoundError")]
    assert fake.calls() == ["ffmpeg -version"]


async def test_one_that_fails_does_not_keep_the_other_from_loading(fake, lines):
    fake(script="exit 3")
    await FfmpegTranscoder(hdr_ffmpeg=fake("hdr-ffmpeg")).warm_up()
    assert lines()[0] == ("WARNING", "loading ffmpeg failed: exit code 3") and len(fake.calls()) == 2


async def test_one_that_hangs_is_ended(fake, lines, monkeypatch, tmp_path):
    fake(script=f"echo $$ > {tmp_path}/pid; exec sleep 60")
    monkeypatch.setattr(adapter, "WARM_UP_TIMEOUT_S", 0.5)
    await FfmpegTranscoder().warm_up()
    assert lines() == [("WARNING", "loading ffmpeg failed: TimeoutError")]
    with pytest.raises(ProcessLookupError):
        os.kill(int((tmp_path / "pid").read_text()), 0)


class Quiet:
    def __getattr__(self, name):
        return lambda *args: None


async def test_the_server_starts_and_stops_without_waiting_for_it(fake, monkeypatch, tmp_path):
    fake(script=f"echo $$ > {tmp_path}/pid; exec sleep 60")
    for name in ("log_versions", "init_db", "_first_start_code"):
        monkeypatch.setattr(main, name, lambda: None)
    monkeypatch.setattr(main, "subtitle_cache", Quiet())

    class Loop:
        def start(self): ...
        async def stop(self): ...

    monkeypatch.setattr(main, "feed_refresh_loop", Loop())
    monkeypatch.setattr(main, "transcoder", FfmpegTranscoder())
    started = time.monotonic()
    async with main.lifespan(main.app):
        assert time.monotonic() - started < 1
        async with asyncio.timeout(5):
            while not (tmp_path / "pid").exists() or not (tmp_path / "pid").read_text().strip():
                await asyncio.sleep(0.01)
    assert time.monotonic() - started < 6
    with pytest.raises(ProcessLookupError):
        os.kill(int((tmp_path / "pid").read_text()), 0)


async def test_the_refresh_loop_does_it_every_round(monkeypatch, session_factory):
    ran = []

    async def warm_up():
        ran.append(1)

    monkeypatch.setattr(transcoder, "warm_up", warm_up)
    monkeypatch.setattr(feed_refresh_loop, "_session_factory", session_factory)
    steps = dict(feed_refresh_loop._steps)
    await feed_refresh_loop._run_step("load ffmpeg", steps["load ffmpeg"])
    assert ran == [1]
