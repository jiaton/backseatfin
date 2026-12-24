import logging
import time
from collections.abc import AsyncIterator, Mapping

from app.stream.ports import (
    Claimant,
    OutputFormat,
    ResolvedInput,
    SourceResolverPort,
    StreamRequest,
    StreamSpec,
    TranscoderPort,
    UnknownSourceError,
    Viewer,
    output_size,
)
from app.stream.slots import SlotPolicy, TooManyStreamsError  # noqa: F401 (re-exported)

log = logging.getLogger(__name__)


class StreamService:
    """Resolves a StreamRequest into a StreamSpec via the resolver for its source kind,
    caps concurrent encodes (who gets a slot: slots.SlotPolicy), and cleans up resolver temp files when the stream ends.
    "test" (synthetic pattern) is built in; every other kind is a registered resolver."""

    def __init__(
        self, transcoder: TranscoderPort, max_concurrent: int, resolvers: Mapping[str, SourceResolverPort]
    ) -> None:
        self._transcoder = transcoder
        self._slots = SlotPolicy(max_concurrent)
        self._resolvers = dict(resolvers)

    def has_source(self, kind: str) -> bool:
        return kind == "test" or kind in self._resolvers

    def add_resolver(self, kind: str, resolver: SourceResolverPort) -> None:
        """An extension's source (app/extensions.py). Never replaces one."""
        if self.has_source(kind):
            raise ValueError(f"the source kind {kind!r} exists already")
        self._resolvers[kind] = resolver

    async def _resolve(self, request: StreamRequest, viewer: Viewer, output: OutputFormat) -> ResolvedInput:
        if request.source == "test":
            width, height, kbps = output_size(output, request)
            return ResolvedInput(
                StreamSpec(
                    input_url=None, output=output, start_seconds=request.start_seconds, max_duration_seconds=600, paced=request.paced,
                    max_width=width, max_height=height, video_kbps=kbps,
                )
            )
        kind, _, source_id = request.source.partition(":")
        resolver = self._resolvers.get(kind)
        if resolver is None or not source_id:
            raise UnknownSourceError(f"unknown source {request.source!r}")
        return await resolver.resolve(source_id, request, viewer, output)

    async def open(
        self, request: StreamRequest, viewer: Viewer, output: OutputFormat, claimant: Claimant,
    ) -> AsyncIterator[bytes]:
        asked = time.monotonic()
        async with self._slots.slot(claimant):
            resolved = await self._resolve(request, viewer, output)
            started: float | None = time.monotonic()
            resolving = started - asked  # with the wait for a slot, and a retry after a bot check
            try:
                async for chunk in self._transcoder.stream(resolved.spec):
                    if started is not None:
                        # The kind only (a registered name): never the video's id or address.
                        kind = request.source.partition(":")[0]
                        log.info("stream start: %s first byte %.2f s after resolve, resolved in %.2f s",
                                 kind, time.monotonic() - started, resolving)
                        started = None
                    yield chunk
            finally:
                for path in resolved.cleanup:
                    try:
                        path.unlink(missing_ok=True)
                    except OSError as e:
                        log.warning("could not remove stream temp file %s: %s", path, e)
