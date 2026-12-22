"""Which of YouTube's streams to send the car. Pure."""

from dataclasses import dataclass

from app.tube.ports import MediaFormat


@dataclass(frozen=True)
class StreamChoice:
    video: MediaFormat
    audio: MediaFormat | None
    # True: H.264 the car decodes as it is, so it's passed through untouched.
    copy: bool


def _sides(f: MediaFormat) -> tuple[int, int]:
    w, h = f.width or 0, f.height or 0
    return (min(w, h) if w and h else h), max(w, h)


def _fits(f: MediaFormat, max_height: int, max_width: int | None) -> bool:
    # Portrait videos (Shorts) are limited by the box too: compare the short side to the
    # height and the long side to the width.
    short, long = _sides(f)
    return short <= max_height and (max_width is None or long <= max_width)


def _covers(f: MediaFormat, box_width: int | None, box_height: int | None) -> bool:
    """Drawn into the box at its own aspect ratio, the picture needs no enlarging: it
    reaches the box's width or its height (the side that limits it). Both orientations
    alike, by the format's real width and height; an unknown side (None/0) never counts."""
    w, h = f.width or 0, f.height or 0
    return bool((box_width and w >= box_width) or (box_height and h >= box_height))


def _track_rank(f: MediaFormat) -> int:
    """Which of a video's sound tracks: the original, else the default, else any other
    (dubs), and a descriptive one only when there's nothing else."""
    note, preference = (f.note or "").lower(), f.language_preference or 0
    # First: yt-dlp gives every HLS track in the original's language the original's 10.
    if "descriptive" in note or preference <= -10:
        return 0
    if "original" in note or preference >= 10:
        return 3
    return 2 if preference >= 5 else 1


def pick_stream(
    formats: list[MediaFormat], max_height: int, box_width: int | None = None, box_height: int | None = None, *,
    hls: bool = False,
) -> StreamChoice | None:
    """The H.264 picture for the level and the screen, plus AAC sound in the original
    language; if the video has no H.264 at all, the best other picture (to be transcoded).
    A video plays from its plain HTTPS files (hls=False); a live stream has only HLS ones.

    H.264 (passed through, never scaled by us; the car's canvas scales it):
    - the level's cap: only formats whose short side (the height, or a portrait video's
      width) is at most `max_height`, the level's height (480/720/1080/1080);
    - among those, the smallest that covers the display box (`_covers`: its width
      ≥ the box's width or its height ≥ the box's height), so the canvas never enlarges it;
    - none covers (or no box): the largest under the cap; none under the cap: the smallest.
    Same size: the highest bitrate. E.g. a 1576×1250 box: low 480p, medium 720p, high and
    max 1080p; a 1080×1920 Short in it: 720×1280 from medium up.

    Other codecs (transcoded, ffmpeg scales to the box): the largest that fits inside
    the level and the box (`_fits`)."""
    direct = [f for f in formats if (f.protocol.startswith("m3u8") if hls else f.protocol == "https")]
    videos = [f for f in direct if f.vcodec and not f.acodec]
    audios = [f for f in direct if f.acodec and not f.vcodec]
    # The language comes before codec and bitrate: a dub is the wrong sound at any quality.
    track = max(map(_track_rank, audios), default=0)
    audios = [f for f in audios if _track_rank(f) == track]
    # "-drc" = dynamic range compressed: quieter loud scenes, not what the film sounds like.
    aac = sorted((f for f in audios if f.acodec.startswith("mp4a") and "drc" not in f.format_id), key=lambda f: f.kbps or 0)
    # Live sound formats have no codec name or rate: the higher id is the better one.
    audio = aac[-1] if aac else max(audios, key=lambda f: (f.kbps or 0, f.format_id), default=None)

    def rate(f: MediaFormat) -> float:
        return f.kbps or 0

    def smallest(pool: list[MediaFormat]) -> MediaFormat:
        least = min(map(_sides, pool))
        return max((f for f in pool if _sides(f) == least), key=rate)

    def covering(candidates: list[MediaFormat]) -> MediaFormat | None:
        if not candidates:
            return None
        capped = [f for f in candidates if _sides(f)[0] <= max_height]
        if not capped:
            return smallest(candidates)
        if covers := [f for f in capped if _covers(f, box_width, box_height)]:
            return smallest(covers)
        return max(capped, key=lambda f: (_sides(f), rate(f)))

    def fitting(candidates: list[MediaFormat]) -> MediaFormat | None:
        limit = min(max_height, box_height) if box_height else max_height
        fit = [f for f in candidates if _fits(f, limit, box_width)]
        pool = fit or sorted(candidates, key=lambda f: f.height or 0)[:1]
        return max(pool, key=lambda f: ((f.height or 0), f.kbps or 0), default=None)

    if video := covering([f for f in videos if f.vcodec.startswith("avc1")]):
        return StreamChoice(video, audio, copy=True)
    if video := fitting(videos):
        return StreamChoice(video, audio, copy=False)
    return None


def h264_sizes(formats: list[MediaFormat]) -> list[MediaFormat]:
    """The H.264 pictures `pick_stream` chooses from first (HLS when the video has any,
    else the plain files), one per size, the highest bitrate of each, smallest first: the
    player words each level with the size it will really get."""
    for hls in (True, False):
        pool = [
            f for f in formats
            if f.vcodec and f.vcodec.startswith("avc1") and not f.acodec and f.width and f.height
            and (f.protocol.startswith("m3u8") if hls else f.protocol == "https")
        ]
        if pool:
            best: dict[tuple[int, int], MediaFormat] = {}
            for f in pool:
                key = (f.width or 0, f.height or 0)
                if key not in best or (f.kbps or 0) > (best[key].kbps or 0):
                    best[key] = f
            return sorted(best.values(), key=lambda f: (_sides(f), f.width or 0))
    return []


def has_picture(formats: list[MediaFormat]) -> bool:
    """Is there a picture `pick_stream` can use, at any size?"""
    return any(pick_stream(formats, 2160, hls=hls) for hls in (True, False))
