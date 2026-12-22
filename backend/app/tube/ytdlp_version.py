"""Which yt-dlp is installed, and whether its challenge solver (yt-dlp-ejs) is the one it
needs: each yt-dlp release pins one exact version and refuses others, and then YouTube's
formats go missing. Reads package metadata only."""

import logging
import re
from importlib import metadata

log = logging.getLogger(__name__)

_PIN = re.compile(r"yt[-_.]dlp[-_.]ejs\s*\(?==\s*([^\s;,)]+)", re.IGNORECASE)


def required_solver(requirements: list[str]) -> str | None:
    """The yt-dlp-ejs version pinned in yt-dlp's requirements; None when there's no exact pin."""
    for requirement in requirements:
        if match := _PIN.match(requirement):
            return match[1]
    return None


def _installed(package: str) -> str | None:
    try:
        return metadata.version(package)
    except metadata.PackageNotFoundError:
        return None


def log_versions() -> None:
    ytdlp, solver = _installed("yt-dlp"), _installed("yt-dlp-ejs")
    log.info("yt-dlp %s, yt-dlp-ejs %s", ytdlp or "not installed", solver or "not installed")
    if ytdlp is None:
        return
    required = required_solver(metadata.requires("yt-dlp") or [])
    if solver is None or (required and solver != required):
        log.warning("yt-dlp %s needs yt-dlp-ejs %s, but %s is installed: YouTube videos may miss formats or "
                    "not play. Restart the server to update both (YTDLP_AUTO_UPDATE=1), or pull a newer image.",
                    ytdlp, required or "(any version)", solver or "none")
