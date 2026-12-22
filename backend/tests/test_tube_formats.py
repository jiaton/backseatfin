from app.tube.formats import pick_stream
from app.tube.ports import MediaFormat


def _v(fid, h, w=None, codec="avc1.640028", proto="https"):
    return MediaFormat(fid, f"https://v.example.com/{fid}", vcodec=codec, acodec=None, height=h, width=w or h * 16 // 9, protocol=proto)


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
    assert pick_stream(FORMATS, 1080, 1000).video.format_id == "135"  # the window is only 1000 wide


def test_portrait_video_is_limited_by_its_short_side():
    shorts = [_v("a", 1920, 1080), _v("b", 1280, 720), _a("140")]
    assert pick_stream(shorts, 720, 1280).video.format_id == "b"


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
    return pick_stream([video, *tracks], 1080, None, hls).audio.format_id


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
