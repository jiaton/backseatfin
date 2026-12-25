import pytest

from app.core.watched import is_finished


@pytest.mark.parametrize(("position", "duration", "watched"), [
    (3569, 3600, False), (3570, 3600, True), (3600, 3600, True),  # the last 30 s
    (26, 30, False), (27, 30, True), (0, 30, False),  # a short clip: its last tenth
    (100, None, False), (100, 0, False),  # a length that isn't known
])
def test_watched_to_the_end(position, duration, watched):
    assert is_finished(position, duration) is watched
