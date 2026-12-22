#!/bin/sh
# Runs the server as PUID:PGID (default 1000:1000), which owns /app/data.
set -e
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
if [ "$(id -u)" = "0" ]; then
  # YouTube changes its site now and then and yt-dlp catches up within days: take the
  # newest release at each start (YTDLP_AUTO_UPDATE=0 keeps the image's). Never fatal.
  # With its "default" extra and dependencies, not --no-deps: each release needs one exact
  # yt-dlp-ejs (the solver for YouTube's JS challenges) and without it formats go missing.
  # only-if-needed leaves every other package alone unless the new yt-dlp needs a newer one
  # (2026.12 did: certifi). pip downloads everything first, so offline changes nothing.
  # The app logs both versions as it starts (app/tube/ytdlp_version.py).
  if [ "${YTDLP_AUTO_UPDATE:-1}" = "1" ]; then
    timeout 60 pip install --quiet --no-cache-dir --disable-pip-version-check --root-user-action=ignore \
      --upgrade --upgrade-strategy only-if-needed "yt-dlp[default]" \
      || echo "yt-dlp update failed (offline?); keeping the installed version"
  fi
  mkdir -p /app/data
  chown "$PUID:$PGID" /app/data
  # Keep the supplementary groups compose added (GPU), but not root's own group 0.
  groups=$(id -G | tr ' ' '\n' | grep -vx 0 | paste -sd, -)
  if [ -n "$groups" ]; then
    exec setpriv --reuid="$PUID" --regid="$PGID" --groups="$groups" "$@"
  fi
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi
exec "$@"
