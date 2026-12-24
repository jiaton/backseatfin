"""Which of YouTube's streams to send the car: its HLS or its files, and which sound track.
The picture's size is `stream/choice.py`'s, the same for every source. Pure."""

from dataclasses import dataclass

from app.stream.choice import h264_by_size, pick_picture
from app.tube.ports import MediaFormat


@dataclass(frozen=True)
class StreamChoice:
    video: MediaFormat
    audio: MediaFormat | None
    # True: H.264 the car decodes as it is, so it's passed through untouched.
    copy: bool


def _of_kind(formats: list[MediaFormat], hls: bool) -> list[MediaFormat]:
    return [f for f in formats if (f.protocol.startswith("m3u8") if hls else f.protocol == "https")]


def _pictures(formats: list[MediaFormat]) -> list[MediaFormat]:
    return [f for f in formats if f.vcodec and not f.acodec]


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


def _pick_sound(audios: list[MediaFormat]) -> MediaFormat | None:
    # The language comes before codec and bitrate: a dub is the wrong sound at any quality.
    track = max(map(_track_rank, audios), default=0)
    audios = [f for f in audios if _track_rank(f) == track]
    # "-drc" = dynamic range compressed: quieter loud scenes, not what the film sounds like.
    aac = sorted((f for f in audios if f.acodec.startswith("mp4a") and "drc" not in f.format_id), key=lambda f: f.kbps or 0)
    # Live sound formats have no codec name or rate: the higher id is the better one.
    return aac[-1] if aac else max(audios, key=lambda f: (f.kbps or 0, f.format_id), default=None)


def pick_stream(
    formats: list[MediaFormat], max_height: int, box_width: int | None = None, box_height: int | None = None, *,
    hls: bool = False,
) -> StreamChoice | None:
    """The picture for the level and the screen (`choice.pick_picture`: H.264 passed
    through, else the best other one, transcoded), plus AAC sound in the original language.
    A video plays from its plain HTTPS files (hls=False); a live stream has only HLS ones."""
    direct = _of_kind(formats, hls)
    choice = pick_picture(_pictures(direct), max_height, box_width, box_height)
    if choice is None:
        return None
    return StreamChoice(choice.picture, _pick_sound([f for f in direct if f.acodec and not f.vcodec]), choice.copy)


def h264_sizes(formats: list[MediaFormat]) -> list[MediaFormat]:
    """The H.264 pictures `pick_stream` chooses from first (HLS when the video has any,
    else the plain files), one per size: the player words each level with the size it will
    really get."""
    return h264_by_size(_pictures(_of_kind(formats, hls=True))) or h264_by_size(_pictures(_of_kind(formats, hls=False)))


def has_picture(formats: list[MediaFormat]) -> bool:
    """Is there a picture `pick_stream` can use, at any size?"""
    return any(pick_stream(formats, 2160, hls=hls) for hls in (True, False))
