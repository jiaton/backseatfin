import json
from pathlib import Path

import pytest

from app.tube.formats import h264_sizes, pick_stream
from app.tube.ports import MediaFormat


def _v(fid, h, w=None, codec="avc1.640028", proto="https", kbps=None):
    return MediaFormat(
        fid, f"https://v.example.com/{fid}", vcodec=codec, acodec=None, height=h, width=w or h * 16 // 9, protocol=proto, kbps=kbps,
    )


def _a(fid, codec="mp4a.40.2", kbps=128):
    return MediaFormat(fid, f"https://v.example.com/{fid}", vcodec=None, acodec=codec, kbps=kbps)


FORMATS = [
    _v("134", 360), _v("135", 480), _v("298", 720), _v("299", 1080), _v("312", 1080, proto="m3u8_native"),
    _v("303", 1080, codec="vp9"), _v("401", 2160, codec="av01.0.12M.08"),
    _a("139", kbps=48), _a("140"), _a("140-drc"), _a("251", codec="opus", kbps=160),
]


def test_best_h264_that_fits_the_level_and_screen_is_copied_with_aac():
    c = pick_stream(FORMATS, 720, 1920)
    assert (c.video.format_id, c.audio.format_id, c.copy) == ("298", "140", True)
    assert pick_stream(FORMATS, 1080, None).video.format_id == "299"  # https, not the HLS one
    # The window is only 1000 wide: 854×480 would be enlarged, 1280×720 covers it.
    assert pick_stream(FORMATS, 1080, 1000).video.format_id == "298"


def test_portrait_video_is_limited_by_its_short_side():
    shorts = [_v("a", 1920, 1080), _v("b", 1280, 720), _a("140")]
    assert pick_stream(shorts, 720, 1280).video.format_id == "b"


# The shape of a real news video's list (made-up ids and URLs): H.264 over HLS and as
# files, VP9 and AV1 alongside.
NEWS = [
    _v("229", 480, proto="m3u8_native", kbps=753), _v("232", 720, proto="m3u8_native", kbps=2864),
    _v("270", 1080, proto="m3u8_native", kbps=4201),
    _v("135", 480, kbps=397), _v("136", 720, kbps=1768), _v("137", 1080, kbps=3002),
    _v("303", 1080, codec="vp09.00.41.08"), _v("399", 1080, codec="av01.0.08M.08"),
    _v("616", 1080, codec="vp09.00.40.08", proto="m3u8_native"),
    _a("140"), MediaFormat("234", "https://v.example.com/234", vcodec=None, acodec="unknown", protocol="m3u8_native"),
]
CAR_BOX = (1576, 1250)  # 804×638 CSS px at DPR 1.96
LEVELS = {"low": 480, "medium": 720, "high": 1080, "max": 1080}


@pytest.mark.parametrize("hls", [True, False])
@pytest.mark.parametrize(("level", "height"), [("low", 480), ("medium", 720), ("high", 1080), ("max", 1080)])
def test_the_car_gets_the_smallest_h264_that_covers_its_box_under_the_level(level, height, hls):
    # Regression: 1920 > the box's 1576 was "too big", so medium, high and max all sent
    # 720p and the car's canvas blew it up 2.2×.
    c = pick_stream(NEWS, LEVELS[level], *CAR_BOX, hls=hls)
    assert (c.video.height, c.video.vcodec[:4], c.copy) == (height, "avc1", True)
    assert c.video.protocol.startswith("m3u8") is hls


SHORT = [
    _v("a", 1920, 1080), _v("b", 1280, 720), _v("c", 854, 480), _v("d", 640, 360), _a("140"),
]


@pytest.mark.parametrize(("level", "fid"), [("low", "c"), ("medium", "b"), ("high", "b"), ("max", "b")])
def test_a_portrait_short_in_the_car_box(level, fid):
    # 720×1280 drawn into 1576×1250 reaches the box's height: it needs no enlarging, so
    # 1080×1920 would only add bytes. 480×854 doesn't reach it: the largest under "low".
    assert pick_stream(SHORT, LEVELS[level], *CAR_BOX).video.format_id == fid


def test_a_portrait_short_in_a_portrait_box_takes_the_bigger_one():
    assert pick_stream(SHORT, 1080, 1080, 1900).video.format_id == "a"
    assert pick_stream(SHORT, 1080, 700, 1240).video.format_id == "b"  # 720 wide covers 700


def test_a_box_smaller_than_480p_gets_the_smallest_covering_format_under_the_cap():
    fmts = [_v("160", 144), _v("133", 240), _v("134", 360), _v("135", 480), _v("298", 720), _a("140")]
    assert pick_stream(fmts, 720, 500, 300).video.format_id == "134"  # 640×360 covers 500×300, 426×240 not
    assert pick_stream(fmts, 240, 500, 300).video.format_id == "133"  # none under 240p covers it


def test_no_box_is_the_largest_under_the_level():
    assert [pick_stream(NEWS, h).video.height for h in (480, 720, 1080)] == [480, 720, 1080]
    assert pick_stream(NEWS, 1080, hls=True).video.format_id == "270"


def test_same_size_takes_the_highest_bitrate():
    fmts = [_v("x", 1080, kbps=2500), _v("y", 1080, kbps=4000), _v("z", 720, kbps=9000), _a("140")]
    assert pick_stream(fmts, 1080, *CAR_BOX).video.format_id == "y"
    assert pick_stream(fmts, 720, *CAR_BOX).video.format_id == "z"


def test_without_h264_the_transcoded_picture_still_fits_the_box():
    fmts = [_v("302", 720, codec="vp9"), _v("303", 1080, codec="vp9"), _a("251", codec="opus")]
    assert pick_stream(fmts, 1080, *CAR_BOX).video.format_id == "302"  # 1920 wide doesn't fit 1576
    assert pick_stream(fmts, 1080).video.format_id == "303"
    assert pick_stream(fmts, 1080, *CAR_BOX).copy is False


def test_h264_sizes_lists_what_the_player_can_get_hls_first():
    assert [(f.width, f.height, f.kbps) for f in h264_sizes(NEWS)] == [(853, 480, 753), (1280, 720, 2864), (1920, 1080, 4201)]
    files = [f for f in NEWS if f.protocol == "https"]
    assert [(f.height, f.kbps) for f in h264_sizes(files)] == [(480, 397), (720, 1768), (1080, 3002)]
    assert h264_sizes([_v("303", 1080, codec="vp9")]) == []


def test_smallest_h264_when_nothing_fits_and_transcode_without_h264():
    assert pick_stream([_v("298", 720), _a("140")], 480, None).video.format_id == "298"
    c = pick_stream([_v("303", 1080, codec="vp9"), _a("251", codec="opus")], 720, None)
    assert (c.video.format_id, c.audio.format_id, c.copy) == ("303", "251", False)
    assert pick_stream([_a("140")], 720, None) is None


def _track(fid, lang=None, pref=None, note=None, kbps=128.0, codec="mp4a.40.2", hls=False):
    """A sound track in one language; HLS ones have no codec name or bitrate."""
    return MediaFormat(
        fid, f"https://v.example.com/{fid}", vcodec=None, acodec="unknown" if hls else codec, kbps=None if hls else kbps,
        protocol="m3u8_native" if hls else "https", language=lang, language_preference=pref, note=note,
    )


def _sound(*tracks, hls=False):
    video = _v("270", 1080, proto="m3u8_native") if hls else _v("137", 1080)
    return pick_stream([video, *tracks], 1080, hls=hls).audio.format_id


def test_the_original_sound_is_played_not_a_dub():
    # Regression: an English video played in Korean: the dub had the higher id and bitrate.
    assert _sound(
        _track("140-0", "en", 10, "English original (default), medium", 129.4),
        _track("140-1", "ko", -1, "Korean, medium", 129.5),
        _track("251-1", "ko", -1, "Korean, medium", 160, codec="opus"),
    ) == "140-0"
    dub = _track("234-9", "ko", None, "Korean - dubbed", hls=True)
    assert _sound(_track("233-1", "en", 10, "English - original (original)", hls=True),
                  _track("234-1", "en", 10, "English - original (original)", hls=True), dub, hls=True) == "234-1"
    # The note alone is enough.
    assert _sound(_track("234-1", "en", None, "English - original", hls=True), dub, hls=True) == "234-1"


def test_the_original_wins_over_a_default_dub_and_over_the_codec():
    default_dub = _track("140-1", "ko", 5, "Korean (default), medium", 130)
    assert _sound(_track("251-0", "en", 10, "English original, medium", codec="opus"), default_dub) == "251-0"
    assert _sound(default_dub, _track("140-2", "ja", -1, "Japanese, medium", 140)) == "140-1"


def test_descriptive_sound_only_when_there_is_nothing_else():
    described = _track("140-9", "en-desc", -10, "English descriptive, medium", 200)
    assert _sound(_track("140-0", "en", 10, "English original (default), medium"), described) == "140-0"
    assert _sound(_track("140-0", "ko", -1, "Korean, medium"), described) == "140-0"
    assert _sound(described) == "140-9"
    # yt-dlp marks every HLS track in the original's language as the original.
    assert _sound(_track("234-0", "en", 10, "English - original (original)", hls=True),
                  _track("234-9", "en", 10, "English - descriptive (original)", hls=True), hls=True) == "234-0"


def test_sound_without_language_data_is_chosen_by_bitrate_or_id():
    assert _sound(_track("139", kbps=48), _track("140"), _track("140-drc", kbps=130), _track("251", codec="opus", kbps=160)) == "140"
    assert _sound(_track("139", pref=-1, note="low", kbps=48), _track("140", pref=-1, note="medium")) == "140"
    # HLS, as live streams have it.
    assert _sound(_track("233", hls=True), _track("234", hls=True), hls=True) == "234"


def test_one_track_is_played_whatever_its_language():
    assert _sound(_track("140", "ko", -1, "Korean, medium")) == "140"
    assert _sound(_track("234", "ko", None, "Korean - dubbed", hls=True), hls=True) == "234"


def test_the_original_is_never_its_drc_version():
    assert _sound(
        _track("140-0", "en", 10, "English original (default), medium", 129),
        _track("140-0-drc", "en", 10, "English original (default), medium, DRC", 131),
        _track("140-1", "ko", -1, "Korean, medium", 130),
    ) == "140-0"


SHARED_CASES = json.loads((Path(__file__).parent / "fixtures" / "stream_sizes.json").read_text())["cases"]


@pytest.mark.parametrize("case", SHARED_CASES, ids=[c["name"] for c in SHARED_CASES])
def test_the_shared_size_cases(case):
    # The player's settings sheet mirrors this rule (quality.ts: pickStreamSize) and runs
    # the same cases: a change to one rule fails the other's test.
    fmts = [
        MediaFormat(f"v{i}", f"https://v.example.com/v{i}", vcodec="avc1.640028", acodec=None, width=w, height=h, kbps=kbps)
        for i, (w, h, kbps) in enumerate(case["sizes"])
    ]
    box = case["box"] or [None, None]
    c = pick_stream([*fmts, _a("140")], case["level"], *box)
    assert [c.video.width, c.video.height, c.video.kbps] == case["expect"]
