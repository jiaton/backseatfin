"""Composition root: the one place concrete adapters are chosen and handed to services.
Routes and main.py import the wired instances from here."""

import logging
import os
from pathlib import Path

from sqlmodel import Session

from app.auth.profiles import ProfileNotFoundError, ProfileService
from app.auth.service import AuthService
from app.core.config import settings
from app.core.db import engine
from app.core.image_hosts import ImageHosts
from app.core.secrets import TokenKeyError, parse_key
from app.emby.adapter import EmbyHttpApi
from app.emby.service import EmbyPlaybackService
from app.emby.subtitles import SubtitleCache
from app.extensions import ExtensionHost
from app.inbox.links import Links
from app.inbox.service import Inbox
from app.stream.adapter import FfmpegTranscoder
from app.stream.service import StreamService
from app.telegram.adapter import HttpTelegram
from app.telegram.service import TelegramBot, unlink as unlink_telegram
from app.telegram.worker import TelegramLoop
from app.tube.adapter import YtDlpTube
from app.tube.google_adapter import HttpYouTubeAccount
from app.tube.google_playlists import GooglePlaylists
from app.tube.google_batches import PlaylistBatches
from app.tube.google_removals import PlaylistRemovals
from app.tube.google_service import GoogleService
from app.tube.history import TubeHistory, delete_profile_rows
from app.tube.library import TubeLibrary
from app.tube.links import YouTubeLinks
from app.tube.playlists import PlaylistLibrary
from app.tube.recommend import Recommender
from app.tube.service import TubeService
from app.tube.urls import IMAGE_HOSTS as YOUTUBE_IMAGE_HOSTS
from app.tube.web_adapter import HttpTubeWeb
from app.tube.worker import FeedRefreshLoop


log = logging.getLogger(__name__)


def _session() -> Session:
    return Session(engine)


def _transcoder() -> FfmpegTranscoder:
    hdr_ffmpeg = settings.hdr_ffmpeg_path if os.access(settings.hdr_ffmpeg_path, os.X_OK) else None
    gpu = settings.gpu_render_device if hdr_ffmpeg and os.access(settings.gpu_render_device, os.R_OK | os.W_OK) else None
    if gpu and (kernel_cache := os.environ.get("NEO_CACHE_DIR")):
        Path(kernel_cache).mkdir(parents=True, exist_ok=True)  # see the Dockerfile
    log.info("HDR tone mapping: %s", "GPU" if gpu else "CPU" if hdr_ffmpeg else "off (no jellyfin-ffmpeg)")
    return FfmpegTranscoder(hdr_ffmpeg=hdr_ffmpeg, gpu_device=gpu)


emby_api = EmbyHttpApi(settings.emby_url)
auth_service = AuthService(settings.api_key, emby_verifier=emby_api)

subtitle_cache = SubtitleCache(emby_api, Path(settings.database_path).parent / "subtitles")
emby_playback = EmbyPlaybackService(emby_api, settings.emby_api_key, subtitle_cache)
# What the image proxy may fetch: each source registers its own image hosts here.
image_hosts = ImageHosts()
image_hosts.register(*YOUTUBE_IMAGE_HOSTS)
tube_service = TubeService(YtDlpTube(), HttpTubeWeb(), Path(settings.database_path).parent / "images", image_hosts)
tube_library = TubeLibrary(tube_service)
tube_history = TubeHistory()
inbox = Inbox()
# Which video a sent link is: YouTube's, then the extensions'.
links = Links(YouTubeLinks(tube_service, tube_history))
recommender = Recommender(tube_service)


def _google() -> GoogleService | None:
    """A profile's Google account (its own playlists), only with all four settings."""
    if not settings.google_configured:
        return None
    try:
        key = parse_key(settings.secrets_key, settings.secrets_key_name)
    except TokenKeyError as e:
        log.error("Google accounts are off: %s (docs/google.md)", e)
        return None
    port = HttpYouTubeAccount(settings.google_client_id, settings.google_client_secret, settings.google_redirect_uri)
    return GoogleService(port, key)


google_service = _google()
google_playlists = GooglePlaylists(google_service) if google_service else None
playlist_library = PlaylistLibrary(tube_service, google_playlists)
playlist_removals = PlaylistRemovals(google_service, _session, tube_service.forget_playlist) if google_service else None
playlist_batches = PlaylistBatches(google_service, playlist_removals) if google_service and playlist_removals else None
feed_refresh_loop = FeedRefreshLoop(
    tube_library, playlist_library, tube_service, _session, settings.feed_refresh_interval_seconds,
    removals=playlist_removals, google=google_service,
)


def _forget_profile_library(session: Session, profile_id: int) -> None:
    """A removed profile's YouTube library and inbox (auth → tube and inbox, wired here)."""
    delete_profile_rows(session, profile_id)
    inbox.forget(session, profile_id)
    tube_library.prune_unfollowed(session)
    playlist_library.prune_unfollowed(session)
    recommender.forget(profile_id)


profile_service = ProfileService(_forget_profile_library)



def _profile_name(session: Session, profile_id: int) -> str | None:
    try:
        return profile_service.get(session, profile_id).name
    except ProfileNotFoundError:
        return None


def _telegram() -> tuple[TelegramBot, TelegramLoop] | tuple[None, None]:
    """The server's Telegram bot, only with its token."""
    token = settings.telegram_bot_token.strip()
    if not token:
        return None, None
    try:
        port = HttpTelegram(token)
    except ValueError:
        log.error("Telegram is off: TELEGRAM_BOT_TOKEN isn't a bot token (docs/telegram.md)")
        return None, None
    bot = TelegramBot(port, links, inbox, _session, _profile_name)
    return bot, TelegramLoop(port, bot)


telegram_bot, telegram_loop = _telegram()


def _disconnect_telegram(session: Session, profile_id: int) -> None:
    if telegram_bot is not None:
        telegram_bot.disconnect(session, profile_id)
    else:  # connected while there was a bot
        unlink_telegram(session, profile_id)


async def disconnect_google(session: Session, profile_id: int) -> None:
    """Revoke the profile's Google account at Google and forget it (what was
    read with it too, and its removals, last: once the switches are off, nothing new is queued)."""
    if google_service is not None:
        await google_service.disconnect(session, profile_id)
    if google_playlists is not None:
        google_playlists.forget(profile_id)
    if playlist_removals is not None:
        await playlist_removals.forget_profile(session, profile_id)


async def remove_profile(session: Session, profile_id: int) -> None:
    """A friend's profile goes. First it's signed out, so nothing new is written for it while
    the rest waits for others, and its Telegram chat is disconnected for the same reason. Then its
    Google account is revoked (auth → tube), and the extensions delete what they keep for it. One
    that fails (ProfileDataError) leaves the profile, signed out, to be removed again: ids are used
    again, so rows left behind would be the next friend's."""
    profile_service.check_removable(session, profile_id)
    profile_service.sign_out(session, profile_id)
    _disconnect_telegram(session, profile_id)
    await disconnect_google(session, profile_id)
    await extension_host.forget_profile(session, profile_id)
    profile_service.remove(session, profile_id)


transcoder = _transcoder()
# Again every round: the system may have dropped it from memory since.
feed_refresh_loop.add_step("load ffmpeg", lambda _session: transcoder.warm_up())
stream_service = StreamService(
    transcoder, max_concurrent=settings.max_concurrent_streams,
    resolvers={"emby": emby_playback, "youtube": tube_service},
)

# Where installed extensions plug in; main.py loads them (app/extensions.py).
extension_host = ExtensionHost(settings, stream_service, image_hosts, feed_refresh_loop, links)
