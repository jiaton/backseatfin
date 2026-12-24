"""The image proxy's allowlist (core/image_hosts.py), as the app wires it and by itself."""

import pytest

from app.container import image_hosts
from app.core.image_hosts import ImageHosts


@pytest.mark.parametrize(
    "url, ok",
    [
        ("https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg", True),
        ("https://i9.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg", True),
        ("https://yt3.ggpht.com/abc=s176", True),
        ("https://yt3.googleusercontent.com/abc=s176", True),
        ("http://i.ytimg.com/vi/x/hqdefault.jpg", False),  # https only
        ("https://i.ytimg.com.evil.example.com/x.jpg", False),
        ("https://other.ytimg.com/x.jpg", False),
        ("https://user@i.ytimg.com/x.jpg", False),
        ("https://i.ytimg.com:8443/x.jpg", False),
        ("https://i.ytimg.com:99999/x.jpg", False),  # not a port at all: refused, not a 500
        ("https://192.168.1.1/x.jpg", False),
        ("https://img.example.com/x.jpg", False),  # nobody registered it
        ("", False),
        # Regression: urlparse drops these, so the host passed and the fetch then raised (a 500).
        ("https://i.ytimg.com/a\tb.jpg", False),
        ("https://i.yti\nmg.com/x.jpg", False),
        ("https://i.ytimg.com/x.jpg\x00", False),
        ("https://i.ytimg.com/x\x7f.jpg", False),
    ],
)
def test_the_app_fetches_images_only_from_youtubes_hosts(url, ok):
    assert image_hosts.allows(url) is ok


def test_nothing_registered_refuses_everything():
    assert not ImageHosts().allows("https://i.ytimg.com/x.jpg")


def test_a_registered_host_is_that_host_only():
    hosts = ImageHosts("img.example.com")
    assert hosts.allows("https://img.example.com/x.jpg") and hosts.allows("https://IMG.example.com/x.jpg")
    assert not hosts.allows("https://a.img.example.com/x.jpg")
    hosts.register("pics.example.org")
    assert hosts.allows("https://img.example.com/x.jpg") and hosts.allows("https://pics.example.org/x.jpg")


def test_a_wildcard_is_every_host_under_it():
    hosts = ImageHosts("*.cdn.example.com")
    assert hosts.allows("https://a.cdn.example.com/x.jpg") and hosts.allows("https://a.b.cdn.example.com/x.jpg")
    for url in (
        "https://cdn.example.com/x.jpg", "https://evilcdn.example.com/x.jpg", "https://a.cdn.example.com.evil.example.org/x.jpg",
        "http://a.cdn.example.com/x.jpg", "https://a.cdn.example.com:8443/x.jpg", "https://user@a.cdn.example.com/x.jpg",
    ):
        assert not hosts.allows(url), url


@pytest.mark.parametrize("pattern", ["", "*", "*.com", "localhost", "192.168.1.1", "*.168.1.1", "a.*.example.com", "https://img.example.com", "img.example.com/x"])
def test_a_pattern_that_is_no_host_name_is_refused(pattern):
    with pytest.raises(ValueError):
        ImageHosts(pattern)
