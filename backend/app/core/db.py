import logging
from pathlib import Path

from sqlalchemy import inspect, text
from sqlmodel import Session, SQLModel, create_engine

from app.core.config import settings

log = logging.getLogger(__name__)

Path(settings.database_path).parent.mkdir(parents=True, exist_ok=True)
engine = create_engine(
    f"sqlite:///{settings.database_path}",
    # Background loops and thread-pool routes touch the DB from other threads.
    connect_args={"check_same_thread": False},
)


def _ensure_column(table: str, column: str, ddl_type: str) -> None:
    """Poor-man's migration for purely additive columns (no migration tool here, see
    AGENTS.md "Data access"). Only "add a nullable/defaulted column"; anything else is
    a manual fixup. table/column/ddl_type are code constants, never user input."""
    with engine.begin() as conn:
        existing = {row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))}
        if existing and column not in existing:
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl_type}"))


def init_db() -> None:
    # Import table modules so their metadata is registered before create_all.
    import app.auth.models  # noqa: F401
    import app.inbox.models  # noqa: F401
    import app.telegram.models  # noqa: F401
    import app.tube.models  # noqa: F401
    from app.core import migrations

    _check_upgrade_path()  # before anything is created or dropped
    SQLModel.metadata.create_all(engine)
    _ensure_column("device", "profile_id", "INTEGER")
    _ensure_column("playlistfollow", "remove_after_play", "BOOLEAN NOT NULL DEFAULT 0")
    _ensure_column("googleaccount", "title_read_at", "DATETIME")
    _ensure_column("playlist", "read_via", "VARCHAR NOT NULL DEFAULT 'anonymous'")
    _ensure_column("playlist", "reader_profile_id", "INTEGER")
    _ensure_column("playlist", "last_read_at", "DATETIME")
    _ensure_column("playlistremoval", "batch_id", "VARCHAR")
    _ensure_column("profileinbox", "source", "VARCHAR NOT NULL DEFAULT 'youtube'")
    _ensure_column("profileinbox", "part", "INTEGER")
    _ensure_column("profileinbox", "thumbnail_url", "VARCHAR")
    _ensure_column("profileinbox", "part_count", "INTEGER")
    migrations.run(engine)  # the owner's profile, and any one-off data copies not done yet
    _drop_removed_tables()


# The YouTube library from before profiles: 1.1.0 copied it into the owner's profile
# ("profiles-1"); dropped since.
LEGACY_TABLES = ("followedchannel", "watchedvideo", "latervideo", "followedplaylist", "searchquery")
# Tables of features that are gone (0.2: YouTube → Emby downloads and the car test
# page; downloaded files on disk are left alone), the legacy tables above, and the
# local Watch later (removed in 1.5.0, its table kept one release for a rollback and dropped in 1.5.1).
REMOVED_TABLES = ("video", "playlistsource", "carreport", *LEGACY_TABLES, "profilelater")


class UnmigratedDatabaseError(RuntimeError):
    pass


def _check_upgrade_path() -> None:
    """A 1.0.x database started on this version directly would have its pre-profile
    tables dropped with nothing copied (the copy lived in 1.1.x only). Refuse to start
    instead, changing nothing. An empty legacy table holds nothing to lose."""
    with engine.begin() as conn:
        tables = set(inspect(conn).get_table_names())
        # Table names are code constants, never user input.
        holding = [t for t in LEGACY_TABLES if t in tables and conn.execute(text(f"SELECT 1 FROM {t} LIMIT 1")).first()]
        if not holding:
            return
        copied = "datamigration" in tables and conn.execute(
            text("SELECT 1 FROM datamigration WHERE name = :name"), {"name": "profiles-1"},
        ).first()
    if not copied:
        raise UnmigratedDatabaseError(
            "This database is from before 1.1.0 (it still has data in "
            f"{', '.join(holding)}): upgrade to 1.1.x first, start it once, then upgrade to this version. "
            "Nothing was changed."
        )


def _drop_removed_tables() -> None:
    with engine.begin() as conn:
        tables = set(inspect(conn).get_table_names())
        for table in REMOVED_TABLES:  # code constants, never user input
            if table in tables:
                conn.execute(text(f"DROP TABLE {table}"))
                log.info("dropped removed table %s", table)


def get_session():
    with Session(engine) as session:
        yield session
