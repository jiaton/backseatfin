"""How a failure is logged without the secrets it may hold."""

import re
from traceback import extract_tb


_URL = re.compile(r"(https?://)(?:[^\s/?#@]*@)?([^\s/?#'\"<>]+)\S*", re.IGNORECASE)


def hide_urls(text: str) -> str:
    """Every http(s) address as scheme://host/…: a stream's path and query are signed, and
    whoever has them can play it. All of it up to the next space goes, punctuation too. Do
    this before cutting a text short: a cut address no longer looks like one."""
    return _URL.sub(r"\1\2/…", text)


def place(e: BaseException) -> str:
    """The exception's type and where it was raised, never its message: that could hold a
    secret (a token, a signed URL)."""
    frames = extract_tb(e.__traceback__)
    return f"{type(e).__name__} at {frames[-1].filename}:{frames[-1].lineno}" if frames else type(e).__name__
