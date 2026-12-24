import pytest

from app.tube.urls import parse_link


@pytest.mark.parametrize(
    "text, expected",
    [
        ("https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30", ("video", "aqz-KE-bpKQ")),
        ("youtu.be/aqz-KE-bpKQ?si=abc", ("video", "aqz-KE-bpKQ")),
        ("https://m.youtube.com/shorts/aqz-KE-bpKQ", ("video", "aqz-KE-bpKQ")),
        ("aqz-KE-bpKQ", ("video", "aqz-KE-bpKQ")),
        ("https://www.youtube.com/playlist?list=PLa1F2ddGya_-UvuAqHAksYnB0qL9yWDO6", ("playlist", "PLa1F2ddGya_-UvuAqHAksYnB0qL9yWDO6")),
        ("https://www.youtube.com/@BlenderStudio/videos", ("channel", "@BlenderStudio")),
        ("https://www.youtube.com/channel/UCz75RVbH8q2jdBJ4SnwuZZQ", ("channel", "UCz75RVbH8q2jdBJ4SnwuZZQ")),
        ("https://evil.example.com/watch?v=aqz-KE-bpKQ", None),
        ("not a link at all", None),
    ],
)
def test_parse_link(text, expected):
    assert parse_link(text) == expected
