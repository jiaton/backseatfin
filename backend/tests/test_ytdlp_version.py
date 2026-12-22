"""yt-dlp and its challenge solver (yt-dlp-ejs) are updated together, and a mismatch is logged."""

import logging
import shlex
from importlib import metadata
from pathlib import Path

import pytest

from app.tube import ytdlp_version

ENTRYPOINT = Path(__file__).parents[1] / "entrypoint.sh"


def test_entrypoint_updates_ytdlp_with_its_solver():
    script = ENTRYPOINT.read_text().replace("\\\n", " ")
    installs = [line for line in script.splitlines()
                if "pip install" in line and not line.lstrip().startswith("#")]
    assert len(installs) == 1
    command = shlex.split(installs[0].split("||")[0])
    assert command[:2] == ["timeout", "60"]
    assert "--upgrade" in command
    assert "yt-dlp[default]" in command  # the extra that pins yt-dlp-ejs
    assert "--no-deps" not in command  # would leave yt-dlp-ejs behind
    assert "||" in installs[0]  # never fatal under `set -e`


def _install(monkeypatch, versions: dict[str, str], requires: list[str]) -> None:
    def version(name: str) -> str:
        if name not in versions:
            raise metadata.PackageNotFoundError(name)
        return versions[name]

    monkeypatch.setattr(ytdlp_version.metadata, "version", version)
    monkeypatch.setattr(ytdlp_version.metadata, "requires", lambda name: requires)


PINNED = ["certifi>=2026.10.19; extra == 'default'", "yt-dlp-ejs==0.9.0; extra == 'default'"]


def _warnings(caplog) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]


def test_matching_versions_are_logged_without_a_warning(monkeypatch, caplog):
    caplog.set_level(logging.INFO)
    _install(monkeypatch, {"yt-dlp": "2026.12.12", "yt-dlp-ejs": "0.9.0"}, PINNED)
    ytdlp_version.log_versions()
    assert "yt-dlp 2026.12.12, yt-dlp-ejs 0.9.0" in caplog.messages
    assert _warnings(caplog) == []


@pytest.mark.parametrize("solver", ["0.8.0", None])
def test_wrong_or_missing_solver_warns(monkeypatch, caplog, solver):
    versions = {"yt-dlp": "2026.12.12"} | ({"yt-dlp-ejs": solver} if solver else {})
    _install(monkeypatch, versions, PINNED)
    ytdlp_version.log_versions()
    [warning] = _warnings(caplog)
    assert "needs yt-dlp-ejs 0.9.0" in warning
    assert (solver or "none") in warning


def test_no_exact_pin_is_not_a_mismatch(monkeypatch, caplog):
    _install(monkeypatch, {"yt-dlp": "2027.1.1", "yt-dlp-ejs": "1.0.0"}, ["yt-dlp-ejs>=0.9; extra == 'default'"])
    ytdlp_version.log_versions()
    assert _warnings(caplog) == []


def test_reads_the_installed_ytdlp_pin():
    """The real package's metadata still has the exact pin this check relies on."""
    assert ytdlp_version.required_solver(metadata.requires("yt-dlp")) == metadata.version("yt-dlp-ejs")
