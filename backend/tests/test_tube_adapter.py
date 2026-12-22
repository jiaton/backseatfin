from app.tube.adapter import YtDlpTube, _is_video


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
