"""Extensions: installed Python packages that add a video source (or anything else with an
API and tables) without a fork. See docs/extensions.md.

A package names a `register(ctx: ExtensionContext)` function in its entry points, group
`backseatfin.extensions`. main.py loads them once the core services exist (container.py)
and before the tables are created. What an extension registers takes effect only when its
whole `register` succeeded: a failing one is logged and skipped, the app starts without it."""

import logging
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from importlib.metadata import EntryPoint, entry_points
from traceback import extract_tb

from fastapi import APIRouter, FastAPI
from sqlmodel import Session

from app.core.config import Settings
from app.core.image_hosts import ImageHosts
from app.core.secrets import parse_key
from app.stream.ports import SourceResolverPort
from app.stream.service import StreamService
from app.tube.worker import FeedRefreshLoop, RefreshStep

log = logging.getLogger(__name__)

GROUP = "backseatfin.extensions"
_KIND = re.compile(r"[a-z][a-z0-9_-]*")

ProfileRemovedHook = Callable[[Session, int], Awaitable[None]]


@dataclass(frozen=True)
class ExtensionHost:
    """The core services extensions plug into (container.py builds it)."""

    settings: Settings
    streams: StreamService
    image_hosts: ImageHosts
    refresh_loop: FeedRefreshLoop
    # (extension name, hook), run by container.remove_profile.
    profile_removed: list[tuple[str, ProfileRemovedHook]] = field(default_factory=list)


class ExtensionContext:
    """What `register` gets. Each call is checked at once (a ValueError says what's wrong)
    and applied together with the others when `register` returns.

    Not here yet: turning a pasted or sent link into an extension's video (the app's `/link`
    and `/send`). It belongs in this class, next to add_resolver."""

    def __init__(self, name: str, host: ExtensionHost) -> None:
        self.name = name
        self._host = host
        self._router = APIRouter(prefix="/api")
        self._resolvers: dict[str, SourceResolverPort] = {}
        self._image_hosts: list[str] = []
        self._refresh_steps: list[tuple[str, RefreshStep]] = []
        self._profile_removed: list[ProfileRemovedHook] = []

    @property
    def settings(self) -> Settings:
        """The server's settings, to read. An extension's own come from its own
        `BaseSettings` class: all of .env is in the environment."""
        return self._host.settings

    @property
    def secrets_key(self) -> bytes | None:
        """The key for app.core.secrets, None when the operator set none. TokenKeyError: the
        one that's set isn't a key."""
        settings = self.settings
        return parse_key(settings.secrets_key, settings.secrets_key_name) if settings.secrets_key else None

    def include_router(self, router: APIRouter) -> None:
        """Mounted under /api: a router with the prefix "/example" answers /api/example/….
        Its routes sign viewers in with app.auth.deps, like the app's own."""
        self._router.include_router(router)

    def add_resolver(self, kind: str, resolver: SourceResolverPort) -> None:
        """Plays the stream source "<kind>:<id>". A kind that exists already is refused."""
        if not _KIND.fullmatch(kind):
            raise ValueError(f"not a source kind: {kind!r}")
        if kind in self._resolvers or self._host.streams.has_source(kind):
            raise ValueError(f"the source kind {kind!r} exists already")
        self._resolvers[kind] = resolver

    def add_image_hosts(self, *patterns: str) -> None:
        """Hosts the image proxy (/api/tube/image) may fetch: "img.example.com", or
        "*.example.com" for every host under it."""
        ImageHosts(*patterns)  # refuses a bad pattern
        self._image_hosts += patterns

    def add_refresh_step(self, name: str, step: RefreshStep) -> None:
        """`async step(session)`, run after every round of the feed refresh loop with a
        session of its own. An exception is logged; the loop and the other steps go on."""
        self._refresh_steps.append((f"{self.name}: {name}", step))

    def on_profile_removed(self, hook: ProfileRemovedHook) -> None:
        """`async hook(session, profile_id)`: delete everything kept for this profile. Runs
        just before the profile itself goes, and is committed after it returns. If it raises,
        the profile stays, so removing it can be tried again: profile ids are used again, and
        rows left behind would be the next friend's."""
        self._profile_removed.append(hook)

    def _apply(self, app: FastAPI) -> None:
        if self._router.routes:
            app.include_router(self._router)
        for kind, resolver in self._resolvers.items():
            self._host.streams.add_resolver(kind, resolver)
        self._host.image_hosts.register(*self._image_hosts)
        for name, step in self._refresh_steps:
            self._host.refresh_loop.add_step(name, step)
        self._host.profile_removed.extend((self.name, hook) for hook in self._profile_removed)


def _where(e: Exception) -> str:
    """The exception's type and place, never its message: that could hold a secret."""
    frames = extract_tb(e.__traceback__)
    return f"{type(e).__name__} at {frames[-1].filename}:{frames[-1].lineno}" if frames else type(e).__name__


def _load(entry: EntryPoint, app: FastAPI, host: ExtensionHost) -> bool:
    try:
        ctx = ExtensionContext(entry.name, host)
        entry.load()(ctx)
        ctx._apply(app)
    except Exception as e:
        log.error("extension %s failed to load and is skipped: %s", entry.name, _where(e))
        return False
    log.info("extension %s %s loaded", entry.name, entry.dist.version if entry.dist else "(no version)")
    return True


def load_extensions(app: FastAPI, host: ExtensionHost) -> list[str]:
    """Load every installed extension, by name; the names of those that loaded."""
    return [e.name for e in sorted(entry_points(group=GROUP), key=lambda e: e.name) if _load(e, app, host)]
