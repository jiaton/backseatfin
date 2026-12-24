"""Extensions: installed Python packages that add a video source (or anything else with an
API and tables) without a fork. See docs/extensions.md.

A package names a `register(ctx: ExtensionContext)` function in its entry points, group
`backseatfin.extensions`. main.py loads them once the core services exist (container.py)
and before the tables are created. What an extension registers takes effect only when its
whole `register` succeeded: a failing one is logged and skipped, the app starts without it."""

import asyncio
import logging
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from importlib.metadata import EntryPoint, entry_points

from fastapi import APIRouter, FastAPI
from sqlalchemy import Table, event
from sqlalchemy.orm import Mapper, configure_mappers
from sqlalchemy.orm.interfaces import EXT_SKIP
from sqlmodel import Session, SQLModel, create_engine

from app.core.config import Settings
from app.core.db import REMOVED_TABLES
from app.core.image_hosts import ImageHosts
from app.core.secrets import parse_key
from app.failure import place
from app.inbox.links import Links
from app.inbox.ports import LinkResolver, ResumePoint
from app.stream.ports import SourceResolverPort
from app.stream.service import StreamService
from app.tube.worker import FeedRefreshLoop, RefreshStep

log = logging.getLogger(__name__)

GROUP = "backseatfin.extensions"
_KIND = re.compile(r"[a-z][a-z0-9_-]*")

ProfileRemovedHook = Callable[[Session, int], Awaitable[None]]
# Per hook, and all of them together: the owner is waiting, and a reverse proxy gives up on
# the request after 60 s. Code that blocks the event loop isn't interrupted.
HOOK_TIMEOUT_S = 20
HOOKS_TIMEOUT_S = 40


class ProfileDataError(Exception):
    """An extension couldn't delete what it keeps for a profile. The message is for the owner."""


@dataclass(frozen=True)
class ExtensionHost:
    """The core services extensions plug into (container.py builds it)."""

    settings: Settings
    streams: StreamService
    image_hosts: ImageHosts
    refresh_loop: FeedRefreshLoop
    links: Links
    # (extension name, hook)
    profile_removed: list[tuple[str, ProfileRemovedHook]] = field(default_factory=list)

    async def forget_profile(self, session: Session, profile_id: int) -> None:
        """Run every removal hook, each committed by itself. ProfileDataError at the first
        that fails: the caller keeps the profile, and all of them run again next time."""
        now = asyncio.get_running_loop().time
        deadline = now() + HOOKS_TIMEOUT_S
        for name, hook in self.profile_removed:
            try:
                async with asyncio.timeout_at(min(deadline, now() + HOOK_TIMEOUT_S)):
                    await hook(session, profile_id)
                session.commit()
            except Exception as e:
                session.rollback()
                log.error("profile %d stays: the extension %s couldn't delete its data: %s", profile_id, name, place(e))
                raise ProfileDataError(
                    f"The extension “{name}” couldn't delete this profile's data. Its devices are signed out; "
                    "try removing it again."
                ) from None


class ExtensionContext:
    """What `register` gets. Each call is checked at once (a ValueError says what's wrong)
    and applied together with the others when `register` returns."""

    def __init__(self, name: str, host: ExtensionHost) -> None:
        self.name = name
        self._host = host
        self._router = APIRouter(prefix="/api")
        self._resolvers: dict[str, SourceResolverPort] = {}
        self._link_resolvers: list[LinkResolver] = []
        self._resume_points: dict[str, ResumePoint] = {}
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

    def add_link_resolver(self, resolver: LinkResolver) -> None:
        """Which of this source's videos a link sent to the car is (app.inbox.ports). Asked
        after YouTube's, for every link in the text."""
        self._link_resolvers.append(resolver)

    def add_resume_point(self, source: str, resume_point: ResumePoint) -> None:
        """Where a profile stopped in a sent video of `source` (its cards' source), so Play in
        the car goes on from there: `resume_point(session, profile_id, card_id, part)`, in
        seconds or None. Asked for every video each time the inbox is read: a quick look at
        the database, no network. One that raises is logged, and the video starts at 0."""
        if not _KIND.fullmatch(source):
            raise ValueError(f"not a source: {source!r}")
        if source in self._resume_points or self._host.links.has_resume_point(source):
            raise ValueError(f"the source {source!r} has a resume point already")
        self._resume_points[source] = resume_point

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
        just before the profile itself goes, with its devices signed out already, and is
        committed after it returns. If it raises or takes too long (HOOK_TIMEOUT_S), the profile
        stays, so removing it can be tried again: profile ids are used again, and rows left
        behind would be the next friend's. So it has to be safe to run twice."""
        self._profile_removed.append(hook)

    def _apply(self, app: FastAPI) -> None:
        if self._router.routes:
            app.include_router(self._router)
        for kind, resolver in self._resolvers.items():
            self._host.streams.add_resolver(kind, resolver)
        for link_resolver in self._link_resolvers:
            self._host.links.add(self.name, link_resolver)
        for source, resume_point in self._resume_points.items():
            self._host.links.add_resume_point(self.name, source, resume_point)
        self._host.image_hosts.register(*self._image_hosts)
        for name, step in self._refresh_steps:
            self._host.refresh_loop.add_step(name, step)
        self._host.profile_removed.extend((self.name, hook) for hook in self._profile_removed)


class _NewModels:
    """The tables and mapped classes made while an extension loads. All of them share one
    metadata and one mapper configuration with the app's: a broken one left there would stop
    init_db, or every query of the app."""

    def __enter__(self) -> "_NewModels":
        self._known = set(SQLModel.metadata.tables)
        self._classes: list[type] = []
        event.listen(Mapper, "after_mapper_constructed", self._mapped)
        return self

    def __exit__(self, *_: object) -> None:
        event.remove(Mapper, "after_mapper_constructed", self._mapped)

    def _mapped(self, mapper: Mapper, cls: type) -> None:
        self._classes.append(cls)

    def _tables(self) -> list[Table]:
        return [t for name, t in SQLModel.metadata.tables.items() if name not in self._known]

    def check(self) -> None:
        """Raises what init_db or the first query would, on a database in memory."""
        if taken := {t.name for t in self._tables()} & set(REMOVED_TABLES):
            raise ValueError(f"init_db drops tables of these names: {taken}")
        if self._classes or self._tables():
            configure_mappers()
            SQLModel.metadata.create_all(create_engine("sqlite://"))

    def discard(self) -> None:
        for table in self._tables():
            SQLModel.metadata.remove(table)
        for cls in self._classes:  # never configured, so never in the way
            event.listen(cls, "before_mapper_configured", lambda *_: EXT_SKIP, retval=True)


def _load(entry: EntryPoint, app: FastAPI, host: ExtensionHost) -> bool:
    with _NewModels() as models:
        try:
            ctx = ExtensionContext(entry.name, host)
            entry.load()(ctx)
            models.check()
            ctx._apply(app)
        except KeyboardInterrupt:
            raise
        except BaseException as e:  # sys.exit() in an extension doesn't stop the server either
            models.discard()
            log.error("extension %s failed to load and is skipped: %s", entry.name, place(e))
            return False
    log.info("extension %s %s loaded", entry.name, entry.dist.version if entry.dist else "(no version)")
    return True


def load_extensions(app: FastAPI, host: ExtensionHost) -> list[str]:
    """Load every installed extension, by name; the names of those that loaded."""
    return [e.name for e in sorted(entry_points(group=GROUP), key=lambda e: e.name) if _load(e, app, host)]
