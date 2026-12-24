"""Which of a video's pictures to send for a quality level and a screen. Pure, and the
same for every source: a source hands in the video-only streams it can play."""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Protocol


class Picture(Protocol):
    """What the choice needs to know about a stream; None = unknown."""

    @property
    def vcodec(self) -> str | None: ...
    @property
    def width(self) -> int | None: ...
    @property
    def height(self) -> int | None: ...
    @property
    def kbps(self) -> float | None: ...


@dataclass(frozen=True)
class PictureChoice[P: Picture]:
    picture: P
    # True: H.264 the car decodes as it is, so it's passed through untouched.
    copy: bool


def _is_h264(p: Picture) -> bool:
    return bool(p.vcodec and p.vcodec.startswith("avc1"))


def _sides(p: Picture) -> tuple[int, int]:
    w, h = p.width or 0, p.height or 0
    return (min(w, h) if w and h else h), max(w, h)


def _rate(p: Picture) -> float:
    return p.kbps or 0


def _fits(p: Picture, max_height: int, max_width: int | None) -> bool:
    # Portrait videos are limited by the box too: compare the short side to the height and
    # the long side to the width.
    short, long = _sides(p)
    return short <= max_height and (max_width is None or long <= max_width)


def _covers(p: Picture, box_width: int | None, box_height: int | None) -> bool:
    """Drawn into the box at its own aspect ratio, the picture needs no enlarging: it
    reaches the box's width or its height (the side that limits it). Both orientations
    alike, by the picture's real width and height; an unknown side (None/0) never counts."""
    w, h = p.width or 0, p.height or 0
    return bool((box_width and w >= box_width) or (box_height and h >= box_height))


def _smallest[P: Picture](pool: Sequence[P]) -> P:
    least = min(map(_sides, pool))
    return max((p for p in pool if _sides(p) == least), key=_rate)


def _covering[P: Picture](pool: Sequence[P], max_height: int, box_width: int | None, box_height: int | None) -> P:
    capped = [p for p in pool if _sides(p)[0] <= max_height]
    if not capped:
        return _smallest(pool)
    if covers := [p for p in capped if _covers(p, box_width, box_height)]:
        return _smallest(covers)
    return max(capped, key=lambda p: (_sides(p), _rate(p)))


def _fitting[P: Picture](pool: Sequence[P], max_height: int, box_width: int | None, box_height: int | None) -> P:
    limit = min(max_height, box_height) if box_height else max_height
    fit = [p for p in pool if _fits(p, limit, box_width)]
    return max(fit or sorted(pool, key=lambda p: p.height or 0)[:1], key=lambda p: (p.height or 0, _rate(p)))


def pick_picture[P: Picture](
    pictures: Sequence[P], max_height: int, box_width: int | None = None, box_height: int | None = None,
) -> PictureChoice[P] | None:
    """The H.264 picture for the level and the screen; if there's no H.264 at all, the best
    other one (to be transcoded). None: no pictures.

    H.264 (passed through, never scaled by us; the car's canvas scales it):
    - the level's cap: only pictures whose short side (the height, or a portrait video's
      width) is at most `max_height`, the level's height (480/720/1080/1080);
    - among those, the smallest that covers the display box (`_covers`: its width
      ≥ the box's width or its height ≥ the box's height), so the canvas never enlarges it;
    - none covers (or no box): the largest under the cap; none under the cap: the smallest.
    Same size: the highest bitrate. E.g. a 1576×1250 box: low 480p, medium 720p, high and
    max 1080p; a 1080×1920 portrait video in it: 720×1280 from medium up.
    The player's `quality.ts: pickStreamSize` mirrors this rule (shared test cases).

    Other codecs (transcoded, ffmpeg scales to the box): the largest that fits inside
    the level and the box (`_fits`)."""
    if h264 := [p for p in pictures if _is_h264(p)]:
        return PictureChoice(_covering(h264, max_height, box_width, box_height), copy=True)
    if pictures:
        return PictureChoice(_fitting(pictures, max_height, box_width, box_height), copy=False)
    return None


def h264_by_size[P: Picture](pictures: Iterable[P]) -> list[P]:
    """The H.264 pictures of known size, one per size, the highest bitrate of each,
    smallest first."""
    best: dict[tuple[int, int], P] = {}
    for p in pictures:
        if not (_is_h264(p) and p.width and p.height):
            continue
        key = (p.width, p.height)
        if key not in best or _rate(p) > _rate(best[key]):
            best[key] = p
    return sorted(best.values(), key=lambda p: (_sides(p), p.width or 0))
