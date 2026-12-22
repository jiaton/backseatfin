import pytest
from yt_dlp.utils import DownloadError

from app.tube.adapter import YtDlpTube, _is_video
from app.tube.ports import TubeBlockedError, TubeNoFormatsError, TubeUnavailableError
from app.tube.video_loader import ATTEMPT_CLIENTS


def test_unavailable_playlist_entries_are_left_out():
    # Regression: YouTube hid a removed video on the playlist's page, but yt-dlp still
    # listed it with no title; it showed on home as its id and stopped play-through.
    assert not _is_video({"id": "YRtYalhmuWA", "title": None, "ie_key": "Youtube"})
    assert not _is_video({"id": "a1", "title": "[Deleted video]"})
    assert not _is_video({"id": "a1", "title": "[Private video]"})
    assert not _is_video({"id": "a1", "title": "A channel", "ie_key": "YoutubeTab"})
    assert _is_video({"id": "a1", "title": "A video", "ie_key": "Youtube"})


def test_sound_formats_carry_their_language(monkeypatch):
    info = {"id": "a1", "title": "A video", "formats": [
        {"format_id": "140-1", "url": "https://v.example.com/140-1", "vcodec": "none", "acodec": "mp4a.40.2", "tbr": 129.5,
         "protocol": "https", "language": "en", "language_preference": 10, "format_note": "English original (default), medium"},
        {"format_id": "234-0", "url": "https://v.example.com/234-0", "vcodec": "none", "acodec": None, "resolution": "audio only",
         "protocol": "m3u8_native", "language": "ko", "format_note": "Korean - dubbed"},
        {"format_id": "137", "url": "https://v.example.com/137", "vcodec": "avc1.640028", "acodec": "none"},
    ]}
    tube = YtDlpTube()
    monkeypatch.setattr(tube, "_extract", lambda url, opts: info)
    assert [(f.language, f.language_preference, f.note) for f in tube.video("a1").formats] == [
        ("en", 10, "English original (default), medium"), ("ko", None, "Korean - dubbed"), (None, None, None),
    ]


HELP = " Use --cookies-from-browser or --cookies for the authentication."


@pytest.mark.parametrize("wording", [
    "Sign in to confirm you're not a bot.",
    "Sign in to confirm you\u2019re not a bot.",
    "Sign in to confirm you\u2019re not a bot. This helps protect our community.",
    "Please sign in. This helps protect our community.",
])
def test_a_bot_check_is_told_apart_by_youtubes_wording(monkeypatch, wording):
    _yt_dlp(monkeypatch, DownloadError(f"ERROR: [youtube] aaaaaaaaaaa: {wording}{HELP}"))
    with pytest.raises(TubeBlockedError) as e:
        YtDlpTube().video("aaaaaaaaaaa")
    assert "cookies" not in str(e.value)


@pytest.mark.parametrize("wording", [
    "Private video. Sign in if you've been granted access to this video.",
    "Sign in to confirm your age. This video may be inappropriate for some users.",
    "Video unavailable",
])
def test_other_refusals_are_not_bot_checks(monkeypatch, wording):
    _yt_dlp(monkeypatch, DownloadError(f"ERROR: [youtube] aaaaaaaaaaa: {wording}"))
    with pytest.raises(TubeUnavailableError) as e:
        YtDlpTube().video("aaaaaaaaaaa")
    assert not isinstance(e.value, TubeBlockedError) and wording in str(e.value)


@pytest.mark.parametrize("wording, no_formats", [
    ("No video formats found!", True),
    ("Requested format is not available. Use --list-formats for a list of available formats", True),
    ("Video unavailable", False),
])
def test_no_readable_format_is_told_apart(monkeypatch, wording, no_formats):
    _yt_dlp(monkeypatch, DownloadError(f"ERROR: [youtube] aaaaaaaaaaa: {wording}"))
    with pytest.raises(TubeUnavailableError) as e:
        YtDlpTube().video("aaaaaaaaaaa")
    assert isinstance(e.value, TubeNoFormatsError) is no_formats and wording in str(e.value)


def test_a_client_set_reaches_yt_dlp(monkeypatch):
    seen = _yt_dlp(monkeypatch, {"id": "aaaaaaaaaaa", "title": "A video"})
    YtDlpTube().video("aaaaaaaaaaa", ("ios_producer", "visionos"))
    YtDlpTube().video("aaaaaaaaaaa")
    assert seen[0]["extractor_args"] == {"youtube": {"player_client": ["ios_producer", "visionos"]}}
    assert "extractor_args" not in seen[1]  # yt-dlp's own default


def test_every_client_we_ask_as_exists_in_yt_dlp_and_needs_no_sign_in():
    # The image's yt-dlp may be older than the one it updates itself to at start; a name
    # that one doesn't have yet is skipped with a warning, so each retry needs a known one.
    from yt_dlp.extractor.youtube._base import INNERTUBE_CLIENTS

    for clients in filter(None, ATTEMPT_CLIENTS):
        known = [INNERTUBE_CLIENTS[c] for c in clients if c in INNERTUBE_CLIENTS]
        assert known and not any(c.get("REQUIRE_AUTH") for c in known)


def _yt_dlp(monkeypatch, result) -> list[dict]:
    """yt-dlp answering `result` (or raising it); returns the options it was made with."""
    options: list[dict] = []

    class Fake:
        def __init__(self, opts):
            options.append(opts)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def extract_info(self, url, download):
            if isinstance(result, Exception):
                raise result
            return result

    monkeypatch.setattr("app.tube.adapter.yt_dlp.YoutubeDL", Fake)
    return options
