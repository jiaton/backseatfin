"""How an extension's failure is logged."""

from traceback import extract_tb


def place(e: BaseException) -> str:
    """The exception's type and where it was raised, never its message: that could hold a
    secret (a token, a signed URL)."""
    frames = extract_tb(e.__traceback__)
    return f"{type(e).__name__} at {frames[-1].filename}:{frames[-1].lineno}" if frames else type(e).__name__
