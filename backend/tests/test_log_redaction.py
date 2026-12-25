"""No stream address in a log line: its path and query are signed (made-up ones here)."""

import asyncio
import os
import re
import stat

import httpx
import pytest
from starlette.websockets import WebSocketDisconnect

import app.stream.routes as stream_routes
import app.tube.worker as worker
from app.failure import hide_urls, place
from app.stream.adapter import FfmpegTranscoder
from app.stream.ports import OutputFormat, StreamSpec
from app.tube.google_removals import PlaylistRemovals

SIGNED = "https://rr3---sn-ab12.media.example.com/videoplayback?expire=1790000000&ip=192.0.2.7&sig=AOq0QJ8wRgIhAP%3D%3D&n=x'y"
HLS = "https://manifest.example.com/api/manifest/hls_playlist/expire/1790000000/sig/AOq0QJ8wRg/playlist/index.m3u8"


@pytest.mark.parametrize(("line", "safe"), [
    (f"[in#0 @ 0x55d0c8a1] Error opening input: Server returned 403 Forbidden (access denied)\nError opening input file {SIGNED}.\n"
     "Error opening input files: Server returned 403 Forbidden (access denied)",
     "[in#0 @ 0x55d0c8a1] Error opening input: Server returned 403 Forbidden (access denied)\nError opening input file "
     "https://rr3---sn-ab12.media.example.com/…\nError opening input files: Server returned 403 Forbidden (access denied)"),
    (f"[hls @ 0x5581] keepalive request failed for '{HLS}' with error: 'End of file' when opening url, retrying with new connection",
     "[hls @ 0x5581] keepalive request failed for 'https://manifest.example.com/… with error: 'End of file' when opening url, retrying "
     "with new connection"),
    ("HTTP://user:pass@media.example.com:8443?sig=SECRET and http://b.example.com/x", "HTTP://media.example.com:8443/… and http://b.example.com/…"),
    ("[https @ 0x55] Will reconnect at 1048576 in 0 second(s), error=Connection reset by peer.",
     "[https @ 0x55] Will reconnect at 1048576 in 0 second(s), error=Connection reset by peer."),
])
def test_addresses_are_cut_to_their_host(line, safe):
    assert hide_urls(line) == safe


def _ffmpeg(tmp_path, monkeypatch, stderr: str) -> None:
    """An "ffmpeg" on PATH that says this and fails."""
    (tmp_path / "said").write_text(stderr)
    fake = tmp_path / "ffmpeg"
    fake.write_text(f"#!/bin/sh\ncat '{tmp_path}/said' >&2\nexit 1\n")
    fake.chmod(fake.stat().st_mode | stat.S_IXUSR)
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ['PATH']}")


@pytest.mark.parametrize("after", ["", " " * 1950])  # the 2000 characters kept may begin inside the address
def test_ffmpegs_error_is_logged_without_the_address(tmp_path, monkeypatch, caplog, after):
    _ffmpeg(tmp_path, monkeypatch, f"Error opening input file {SIGNED}{after}\nServer returned 403 Forbidden")

    async def play():
        return [c async for c in FfmpegTranscoder().stream(StreamSpec(input_url=SIGNED, output=OutputFormat.H264_TS))]

    assert asyncio.run(play()) == []
    assert "ffmpeg exited 1: " in caplog.text and "403 Forbidden" in caplog.text
    assert "sig=" not in caplog.text and "AOq0QJ8w" not in caplog.text and "192.0.2.7" not in caplog.text


def test_a_failing_stream_is_logged_without_the_address(owner_client, monkeypatch, caplog):
    class Streams:
        async def open(self, *_):
            httpx.Response(403, request=httpx.Request("GET", SIGNED)).raise_for_status()
            yield b""

    monkeypatch.setattr(stream_routes, "stream_service", Streams())
    with owner_client.websocket_connect("/api/stream/ws?source=example:a1") as ws, pytest.raises(WebSocketDisconnect) as e:
        ws.receive_bytes()
    assert (e.value.code, e.value.reason) == (1011, "server error")
    assert "stream example:a1 failed" in caplog.text and "HTTPStatusError" in caplog.text and "media.example.com/…" in caplog.text
    assert "sig=" not in caplog.text and "192.0.2.7" not in caplog.text


def _refused(*_):
    httpx.Response(403, request=httpx.Request("GET", SIGNED)).raise_for_status()


def _safe(caplog, said: str, ours: str) -> None:
    [line] = [r for r in caplog.records if said in r.getMessage()]
    assert "HTTPStatusError at " in line.getMessage() and line.exc_info is None
    assert re.search(rf", from \S*/app/tube/{ours}\.py:\d+$", line.getMessage())  # raised in httpx: where we called it
    assert "sig=" not in caplog.text and "192.0.2.7" not in caplog.text and "example.com" not in caplog.text


def test_a_failing_feed_refresh_is_logged_without_the_address(session_factory, monkeypatch, caplog):
    monkeypatch.setattr(worker, "prune_removals", _refused)
    loop = worker.FeedRefreshLoop(None, None, None, session_factory, 3600)
    ran = asyncio.Event()

    async def step(_session):
        ran.set()

    async def main():
        loop.add_step("after it", step)  # the round goes on
        loop.start()
        await asyncio.wait_for(ran.wait(), 5)
        await loop.stop()

    asyncio.run(main())
    _safe(caplog, "feed refresh iteration failed", "worker")


def test_failing_playlist_removals_are_logged_without_the_address(caplog):
    asyncio.run(PlaylistRemovals(None, _refused)._run_in_own_session())
    _safe(caplog, "playlist removals failed", "google_removals")


def test_a_failure_of_our_own_names_its_place_once():
    try:
        hide_urls(None)  # type: ignore[arg-type]
    except TypeError as e:
        assert re.fullmatch(r"TypeError at \S*/app/failure\.py:\d+", place(e))
