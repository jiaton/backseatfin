"""Browsing YouTube (cached) and playing it: the `youtube:<id>` stream resolver."""

import asyncio
import hashlib
import logging
import re
import time
from pathlib import Path

from app.core.image_hosts import ImageHosts
from app.stream.ports import (
    OutputFormat,
    ResolvedInput,
    SourceBlockedError,
    SourceUnavailableError,
    StreamRequest,
    StreamSpec,
    Viewer,
    output_size,
    quality_preset,
)
from app.tube.cache import TtlCache
from app.tube.captions import parse_json3
from app.tube.formats import StreamChoice, pick_stream
from app.tube.ports import (
    ChannelPage,
    Cue,
    PlaylistPage,
    SearchKind,
    SearchResults,
    TubeBlockedError,
    TubeSourcePort,
    TubeUnavailableError,
    TubeWebPort,
    VideoCard,
    VideoDetails,
)
from app.tube.urls import CHANNEL_ID, PLAYLIST_ID, VIDEO_ID, is_youtube_caption
from app.tube.video_loader import VIEWER_ATTEMPTS, VideoLoader

log = logging.getLogger(__name__)

SEARCH_TTL_S = 600
CAPTION_TTL_S = 3600
LIST_TTL_S = 1800
# Stream URLs say when they expire (~6 h); stop using them well before that.
URL_MARGIN_S = 1800
VIDEO_DEFAULT_TTL_S = 3600
SEARCH_LIMIT = 30
LIST_LIMIT = 60
IMAGE_CACHE_FILES = 4000
# (the level's height, the display box's width, its height) for pick_stream
_Size = tuple[int, int | None, int | None]
# The API's and the stream's reason for a bot check; the app words it.
BLOCKED_REASON = "youtube_blocked"


class InvalidIdError(Exception):
    pass


def _video_ttl(d: VideoDetails) -> float:
    return max(60.0, d.expires_at - time.time() - URL_MARGIN_S) if d.expires_at else VIDEO_DEFAULT_TTL_S


def _source_error(e: Exception) -> SourceUnavailableError:
    return SourceBlockedError(BLOCKED_REASON) if isinstance(e, TubeBlockedError) else SourceUnavailableError(str(e))


def _check(pattern, value: str, what: str) -> str:
    if not pattern.match(value):
        raise InvalidIdError(f"not a YouTube {what} id: {value!r}")
    return value


class TubeService:
    def __init__(self, source: TubeSourcePort, web: TubeWebPort, image_dir: Path, image_hosts: ImageHosts) -> None:
        self._source = source
        self._web = web
        self._image_dir = image_dir
        self._image_hosts = image_hosts
        self._searches: TtlCache[SearchResults] = TtlCache(200)
        self._videos = VideoLoader(lambda video_id, clients: self._source.video(video_id, clients), _video_ttl)
        self._channels: TtlCache[ChannelPage] = TtlCache(200)
        self._playlists: TtlCache[PlaylistPage] = TtlCache(100)
        self._captions: TtlCache[list[Cue]] = TtlCache(50)

    # --- browsing ---------------------------------------------------------------------

    async def search(self, query: str, kind: SearchKind) -> SearchResults:
        query = " ".join(query.split())[:200]
        if not query:
            return SearchResults()
        return await self._searches.get(
            f"{kind.value}:{query.lower()}", lambda: asyncio.to_thread(self._source.search, query, kind, SEARCH_LIMIT), SEARCH_TTL_S
        )

    async def video(self, video_id: str) -> VideoDetails:
        """For a viewer who is waiting: a bot check is tried again (video_loader.py)."""
        return await self._videos.load(_check(VIDEO_ID, video_id, "video"))

    async def card(self, video_id: str) -> VideoCard:
        """Just what the video is, for the progress reports every 10 s of playing: never
        asks YouTube again for a video whose stream URLs merely expired, and asks once,
        not at all while it's blocked."""
        _check(VIDEO_ID, video_id, "video")
        if known := self._videos.known(video_id):
            return known.card
        if self._videos.backing_off(video_id):
            raise TubeBlockedError("YouTube asked the server to confirm it's not a bot")
        return (await self._videos.load(video_id, attempts=1)).card

    async def captions(self, video_id: str, track_id: str) -> list[Cue]:
        """A caption track's cues (cached with the video; YouTube's caption URLs expire with
        its stream URLs)."""
        details = await self.video(video_id)
        track = next((t for t in details.captions if t.id == track_id), None)
        if track is None:
            raise InvalidIdError(f"no caption track {track_id!r}")
        if not is_youtube_caption(track.url):
            raise InvalidIdError("not a YouTube caption URL")
        return await self._captions.get(
            f"{video_id}:{track_id}", lambda: self._load_captions(track.url), CAPTION_TTL_S
        )

    async def _load_captions(self, url: str) -> list[Cue]:
        try:
            return parse_json3(await self._web.fetch_text(url))
        except ValueError as e:
            raise TubeUnavailableError(f"unreadable captions: {e}") from e

    async def channel_feed(self, channel_id: str) -> list[VideoCard]:
        return await self._web.channel_feed(channel_id)

    def prefetch(self, video_id: str) -> None:
        """Start extracting a video now (a page about to offer Play), so Play is quick.
        One attempt, and none while YouTube's bot check is keeping the video."""
        if VIDEO_ID.match(video_id) and self._videos.peek(video_id) is None and not self._videos.backing_off(video_id):
            task = asyncio.create_task(self._videos.load(video_id, attempts=1))
            task.add_done_callback(lambda t: t.cancelled() or t.exception())

    async def channel(self, channel_id: str) -> ChannelPage:
        _check(CHANNEL_ID, channel_id, "channel")
        return await self._channels.get(
            channel_id, lambda: asyncio.to_thread(self._source.channel, channel_id, LIST_LIMIT), LIST_TTL_S
        )

    async def playlist(self, playlist_id: str, fresh: bool = False) -> PlaylistPage:
        """fresh: skip the cache (a followed playlist the viewer just added to)."""
        _check(PLAYLIST_ID, playlist_id, "playlist")
        if fresh:
            self._playlists.drop(playlist_id)
        return await self._playlists.get(
            playlist_id, lambda: asyncio.to_thread(self._source.playlist, playlist_id, LIST_LIMIT), LIST_TTL_S
        )

    def forget_playlist(self, playlist_id: str) -> None:
        """It changed on YouTube (google_removals): the next look reads it again."""
        self._playlists.drop(playlist_id)

    async def image(self, url: str) -> tuple[bytes, str]:
        """A thumbnail/avatar through our server (the car never contacts the source's image
        host, e.g. Google, for it), cached on disk. Registered hosts only."""
        if not self._image_hosts.allows(url):
            raise InvalidIdError("not an image URL this server fetches")
        name = hashlib.sha256(url.encode()).hexdigest()
        cached = next(self._image_dir.glob(f"{name}.*"), None) if self._image_dir.exists() else None
        if cached:
            return cached.read_bytes(), "image/" + cached.suffix.removeprefix(".")
        data, content_type = await self._web.fetch_image(url)
        self._image_dir.mkdir(parents=True, exist_ok=True)
        suffix = re.sub(r"[^a-z0-9]", "", content_type.removeprefix("image/").lower())[:8] or "jpeg"
        (self._image_dir / f"{name}.{suffix}").write_bytes(data)
        return data, content_type

    def prune_images(self) -> None:
        """Keep the newest IMAGE_CACHE_FILES images."""
        if not self._image_dir.exists():
            return
        files = sorted(self._image_dir.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
        for old in files[IMAGE_CACHE_FILES:]:
            old.unlink(missing_ok=True)

    # --- playing (SourceResolverPort for "youtube:<id>") --------------------------------

    async def _playable(self, details: VideoDetails, size: _Size) -> StreamChoice | None:
        """HLS first: short segment requests, so no hour-long connection for YouTube to
        cut, and its URLs kept playing when every file URL answered 403 (2026-10-23).
        The plain files are the fallback. Live streams have only HLS."""
        for hls in (True, False):
            choice = pick_stream(details.formats, *size, hls=hls)
            if choice and await self._works(choice):
                return choice
        return None

    async def _works(self, choice: StreamChoice) -> bool:
        """Both URLs answer: the sound can come from another YouTube client than the picture."""
        urls = [choice.video.url, *([choice.audio.url] if choice.audio else [])]
        return all(await asyncio.gather(*(self._web.url_works(u) for u in urls)))

    async def resolve(self, source_id: str, request: StreamRequest, viewer: Viewer, output: OutputFormat) -> ResolvedInput:
        was_cached = self._videos.peek(source_id) is not None
        try:
            details = await self.video(source_id)
        except (InvalidIdError, TubeUnavailableError) as e:
            raise _source_error(e) from e
        live = details.card.is_live
        width, height, kbps = output_size(output, request)
        # The level's own height (not shrunk to the box) and the box: a passed-through
        # picture is the smallest that covers the box (choice.pick_picture).
        size: _Size = (quality_preset(output, request.quality)[0], request.max_width, request.max_height)
        choice = await self._playable(details, size)
        if choice is None and details.formats:
            # Expired or revoked early: extract again (once; with a bot check's retries only
            # if this stream start hasn't extracted already).
            log.info("stream URLs for %s stopped working; extracting again", source_id)
            self._videos.drop(source_id)
            try:
                details = await self._videos.load(source_id, attempts=VIEWER_ATTEMPTS if was_cached else 1)
            except TubeUnavailableError as e:
                raise _source_error(e) from e
            choice = await self._playable(details, size)
            if choice is None:  # let ffmpeg try anyway and say what's wrong
                choice = pick_stream(details.formats, *size, hls=True) or pick_stream(details.formats, *size)
        if choice is None:
            raise SourceUnavailableError("YouTube offers no stream for this video")
        return ResolvedInput(StreamSpec(
            input_url=choice.video.url,
            audio_url=choice.audio.url if choice.audio else None,
            output=output,
            start_seconds=0 if live else request.start_seconds,  # live: always the live edge
            paced=request.paced,
            max_width=width,
            max_height=height,
            video_kbps=kbps,
            copy_video=choice.copy and output is OutputFormat.H264_TS,
        ))
