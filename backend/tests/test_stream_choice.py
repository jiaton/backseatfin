"""Which picture for a level and a screen, whatever the source (stream/choice.py)."""

import json
from dataclasses import dataclass
from pathlib import Path

import pytest

from app.stream.choice import h264_by_size, pick_picture


@dataclass(frozen=True)
class Pic:
    height: int | None
    width: int | None
    kbps: float | None = None
    vcodec: str | None = "avc1.640028"


def _p(height, kbps=None, codec="avc1.640028"):
    return Pic(height, height * 16 // 9, kbps, codec)


CAR_BOX = (1576, 1250)  # 804×638 CSS px at DPR 1.96
LEVELS = {"low": 480, "medium": 720, "high": 1080, "max": 1080}
SHORT = [Pic(1920, 1080), Pic(1280, 720), Pic(854, 480), Pic(640, 360)]


def _height(*args):
    return pick_picture(*args).picture.height


def test_portrait_video_is_limited_by_its_short_side():
    assert _height([Pic(1920, 1080), Pic(1280, 720)], 720, 1280) == 1280


@pytest.mark.parametrize(("level", "height"), [("low", 854), ("medium", 1280), ("high", 1280), ("max", 1280)])
def test_a_portrait_short_in_the_car_box(level, height):
    # 720×1280 drawn into 1576×1250 reaches the box's height: it needs no enlarging, so
    # 1080×1920 would only add bytes. 480×854 doesn't reach it: the largest under "low".
    assert _height(SHORT, LEVELS[level], *CAR_BOX) == height


def test_a_portrait_short_in_a_portrait_box_takes_the_bigger_one():
    assert _height(SHORT, 1080, 1080, 1900) == 1920
    assert _height(SHORT, 1080, 700, 1240) == 1280  # 720 wide covers 700


def test_a_box_smaller_than_480p_gets_the_smallest_covering_picture_under_the_cap():
    pics = [_p(h) for h in (144, 240, 360, 480, 720)]
    assert _height(pics, 720, 500, 300) == 360  # 640×360 covers 500×300, 426×240 not
    assert _height(pics, 240, 500, 300) == 240  # none under 240p covers it


def test_no_box_is_the_largest_under_the_level():
    assert [_height([_p(480), _p(720), _p(1080)], h) for h in (480, 720, 1080)] == [480, 720, 1080]


def test_same_size_takes_the_highest_bitrate():
    pics = [_p(1080, 2500), _p(1080, 4000), _p(720, 9000)]
    assert pick_picture(pics, 1080, *CAR_BOX).picture == pics[1]
    assert pick_picture(pics, 720, *CAR_BOX).picture == pics[2]


def test_h264_wins_over_a_bigger_picture_that_needs_transcoding():
    c = pick_picture([_p(2160, codec="av01.0.12M.08"), _p(720), _p(1080, codec="vp9")], 1080, *CAR_BOX)
    assert (c.picture.height, c.copy) == (720, True)


def test_without_h264_the_transcoded_picture_fits_the_box():
    pics = [_p(720, codec="vp9"), _p(1080, codec="vp9")]
    c = pick_picture(pics, 1080, *CAR_BOX)
    assert (c.picture.height, c.copy) == (720, False)  # 1920 wide doesn't fit 1576
    assert _height(pics, 1080) == 1080
    assert _height(pics, 480, *CAR_BOX) == 720  # nothing fits: the smallest


def test_the_smallest_when_nothing_is_within_the_level_and_none_without_pictures():
    assert _height([_p(1080), _p(720)], 480) == 720
    assert pick_picture([], 720) is None


def test_h264_by_size_is_one_per_size_the_best_bitrate_smallest_first():
    pics = [_p(1080, 3000), _p(480, 400), _p(480, 700), _p(720, codec="vp9"), Pic(None, None)]
    assert h264_by_size(pics) == [pics[2], pics[0]]


SHARED_CASES = json.loads((Path(__file__).parent / "fixtures" / "stream_sizes.json").read_text())["cases"]


@pytest.mark.parametrize("case", SHARED_CASES, ids=[c["name"] for c in SHARED_CASES])
def test_the_shared_size_cases(case):
    # The player's settings sheet mirrors this rule (quality.ts: pickStreamSize) and runs
    # the same cases: a change to one rule fails the other's test.
    pics = [Pic(h, w, kbps) for w, h, kbps in case["sizes"]]
    c = pick_picture(pics, case["level"], *(case["box"] or [None, None]))
    assert c.copy and [c.picture.width, c.picture.height, c.picture.kbps] == case["expect"]
