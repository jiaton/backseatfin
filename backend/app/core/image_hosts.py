"""The hosts the image proxy may fetch from. Each source registers its own when it's wired
(container.py); anything else is refused, so the proxy can't be pointed at another address
(the server's LAN, for one). Pure."""

import re
from urllib.parse import urlparse

# A host name, or "*." and one with at least two labels. The last label has a letter first,
# so an IP address can't be registered.
_LABEL = r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?"
_PATTERN = re.compile(rf"(?:\*\.)?(?:{_LABEL}\.)+[a-z][a-z0-9-]*[a-z0-9]")


class ImageHosts:
    def __init__(self, *patterns: str) -> None:
        self._exact: set[str] = set()
        self._suffixes: tuple[str, ...] = ()
        self.register(*patterns)

    def register(self, *patterns: str) -> None:
        """"img.example.com" = that host only; "*.example.com" = every host under it (not
        example.com itself)."""
        for pattern in patterns:
            if not _PATTERN.fullmatch(pattern):
                raise ValueError(f"not an image host pattern: {pattern!r}")
            if pattern.startswith("*."):
                self._suffixes += (pattern[1:],)
            else:
                self._exact.add(pattern)

    def allows(self, url: str) -> bool:
        """https on the default port, no user name, no control characters (urlparse drops
        some, so it would check another address than the one fetched), a registered host."""
        if any(ord(c) < 0x20 or 0x7F <= ord(c) < 0xA0 for c in url):
            return False
        try:
            u = urlparse(url)
            host, port = u.hostname or "", u.port
        except ValueError:
            return False
        if u.scheme != "https" or port is not None or u.username:
            return False
        return host in self._exact or host.endswith(self._suffixes)
