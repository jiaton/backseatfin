"""yt-dlp and its challenge solver (yt-dlp-ejs) are updated together, and a mismatch is logged."""

import logging
import os
import re
import shlex
import subprocess
import sys
from importlib import metadata
from pathlib import Path

import pytest

from app.tube import ytdlp_version

ENTRYPOINT = Path(__file__).parents[1] / "entrypoint.sh"


# Stands in for pip: records each call, whether `timeout` ran it, and its constraints.
FAKE_PIP = """#!/bin/sh
echo "${UNDER_TIMEOUT:-no-timeout} $*" >> "$CALLS"
while [ $# -gt 0 ]; do
  [ "$1" = --constraint ] && cat "$2" >> "$CONSTRAINTS"
  [ "$1" = download ] && action=download
  [ "$1" = install ] && action=install
  [ "$1" = check ] && action=check && echo "check says hello"
  shift
done
[ "$action" != "$FAIL" ]
"""
FAKE_TIMEOUT = """#!/bin/sh
limit=$1; shift
UNDER_TIMEOUT="timeout-$limit" exec "$@"
"""


def _run_update(tmp_path, fail: str = "", python: str = sys.executable) -> tuple[str, list[list[str]], str]:
    """The entrypoint's update step with a fake pip: (output, pip calls, constraints)."""
    function = re.search(r"^update_ytdlp\(\) \{\n.*?^\}\n", ENTRYPOINT.read_text(), re.M | re.S)[0]
    bin_dir, scratch = tmp_path / "bin", tmp_path / "scratch"
    bin_dir.mkdir()
    scratch.mkdir()
    for name, script in {"pip": FAKE_PIP, "timeout": FAKE_TIMEOUT}.items():
        (bin_dir / name).write_text(script)
        (bin_dir / name).chmod(0o755)
    (bin_dir / "python").symlink_to(python)
    calls, constraints = tmp_path / "calls", tmp_path / "constraints"
    env = os.environ | {"PATH": f"{bin_dir}:{os.environ['PATH']}", "TMPDIR": str(scratch), "FAIL": fail,
                        "CALLS": str(calls), "CONSTRAINTS": str(constraints),
                        "PYTHONPATH": os.pathsep.join(filter(None, sys.path))}
    result = subprocess.run(["sh", "-c", f"set -e\n{function}\nupdate_ytdlp\necho started"],
                            env=env, capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stderr
    assert result.stdout.endswith("started\n")  # never fatal under `set -e`
    assert list(scratch.iterdir()) == []  # the downloads are cleaned up
    return result.stdout, [shlex.split(line) for line in calls.read_text().splitlines()], constraints.read_text()


def test_update_downloads_with_a_timeout_and_installs_locally_without(tmp_path):
    output, [download, install, check], constraints = _run_update(tmp_path)
    assert download[:3] == ["timeout-60", "download", "--quiet"]
    # Killed halfway, an install leaves a yt-dlp the app can't import.
    assert install[:2] == ["no-timeout", "install"]
    assert {"--no-index", "--find-links", "--upgrade"} <= set(install)
    assert install[install.index("--upgrade-strategy") + 1] == "only-if-needed"
    assert install[install.index("--find-links") + 1] == download[download.index("--dest") + 1]
    for command in (download, install):
        assert command[-1] == "yt-dlp[default]"  # the extra that pins yt-dlp-ejs
        assert "--no-deps" not in command  # would leave yt-dlp-ejs behind
        assert "--only-binary=:all:" in command  # no build script runs as root
    assert check[:2] == ["no-timeout", "check"]
    major = int(metadata.version("websockets").split(".")[0])
    assert constraints.splitlines() == [f"websockets<{major + 1}"] * 2  # both steps
    assert "pip check: check says hello" in output
    assert "WARNING" not in output


def test_failed_download_installs_nothing(tmp_path):
    output, calls, _ = _run_update(tmp_path, fail="download")
    assert [call[1] for call in calls] == ["download", "check"]
    assert "keeping the installed version" in output


@pytest.mark.parametrize("fail, warning", [
    ("install", "WARNING: installing the yt-dlp update failed"),
    ("check", "WARNING: pip check: check says hello"),
])
def test_failed_install_or_check_warns(tmp_path, fail, warning):
    assert warning in _run_update(tmp_path, fail)[0]


def test_unknown_websockets_updates_without_the_limit(tmp_path):
    output, calls, constraints = _run_update(tmp_path, python="/bin/false")
    assert [call[1] for call in calls] == ["download", "install", "check"]
    assert constraints == ""
    assert "websockets isn't installed" in output
    assert "offline" not in output


def test_update_can_be_switched_off():
    assert re.search(r'if \[ "\$\{YTDLP_AUTO_UPDATE:-1\}" = "1" \]; then\n\s+update_ytdlp\n\s+fi', ENTRYPOINT.read_text())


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
