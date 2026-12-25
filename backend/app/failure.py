"""How a failure is logged without the secrets it may hold."""

import re
from pathlib import Path
from traceback import extract_tb


_APP = str(Path(__file__).parent) + "/"
_URL = re.compile(r"(https?://)(?:[^\s/?#@]*@)?([^\s/?#'\"<>]+)\S*", re.IGNORECASE)


def hide_urls(text: str) -> str:
    """Every http(s) address as scheme://host/…: a stream's path and query are signed, and
    whoever has them can play it. All of it up to the next space goes, punctuation too. Do
    this before cutting a text short: a cut address no longer looks like one."""
    return _URL.sub(r"\1\2/…", text)


def place(e: BaseException) -> str:
    """The exception's type and where it was raised, never its message: that could hold a
    secret (a token, a signed URL). Raised in a library: also the last line of ours."""""
    frames = extract_tb(e.__traceback__)
    if not frames:
        return type(e).__name__
    ours = next((f for f in reversed(frames) if f.filename.startswith(_APP)), frames[-1])
    said = f"{type(e).__name__} at {frames[-1].filename}:{frames[-1].lineno}"
    return said if ours is frames[-1] else f"{said}, from {ours.filename}:{ours.lineno}"
