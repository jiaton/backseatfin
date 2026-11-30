"""After 1.1.0: the pre-profile tables go, what 1.1.0 copied stays; and the run-once
mechanism for future data copies."""

import logging

from sqlalchemy import create_engine, text
from sqlmodel import Session, select

import app.core.db as db
from app.core import migrations
from app.tube.models import ProfileWatched

LEGACY = ("followedchannel", "watchedvideo", "latervideo", "followedplaylist", "searchquery")
T = "'2026-10-01 12:00:00.000000'"


def _tables(eng) -> set[str]:
    with eng.begin() as c:
        return {r[0] for r in c.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}


def test_a_1_1_database_loses_the_pre_profile_tables_and_keeps_its_profiles(tmp_path, monkeypatch):
    """Like prod after 1.1.0: the new tables filled by profiles-1, the old ones still there."""
    eng = create_engine(f"sqlite:///{tmp_path}/v11.db")
    monkeypatch.setattr(db, "engine", eng)
    with eng.begin() as c:
        for table in LEGACY:  # the old tables, with a row each (their exact columns don't matter here)
            c.execute(text(f"CREATE TABLE {table} (id VARCHAR PRIMARY KEY)"))
            c.execute(text(f"INSERT INTO {table} VALUES ('old')"))
    db.init_db()
    with eng.begin() as c:
        c.execute(text("INSERT INTO datamigration VALUES ('profiles-1', " + T + ")"))
        c.execute(text(
            "INSERT INTO profilewatched (profile_id, video_id, title, position_seconds, finished, watched_at) "
            f"VALUES (1, 'watched0001', 'Half seen', 300, 0, {T})"
        ))
    db.init_db()
    db.init_db()  # idempotent
    assert not _tables(eng) & set(LEGACY)
    with Session(eng) as s:
        assert [w.video_id for w in s.exec(select(ProfileWatched)).all()] == ["watched0001"]
    with eng.begin() as c:
        assert [tuple(r) for r in c.execute(text("SELECT name, is_owner FROM profile"))] == [("Owner", 1)]
        assert [r[0] for r in c.execute(text("SELECT name FROM datamigration"))] == ["profiles-1"]  # the record stays


def test_a_copy_runs_once_is_marked_done_and_logs_what_it_copied(tmp_path, monkeypatch, caplog):
    eng = create_engine(f"sqlite:///{tmp_path}/copy.db")
    monkeypatch.setattr(db, "engine", eng)
    runs = []

    def copy_example(session) -> dict[str, int]:
        runs.append(1)
        return {"rows": 3, "devices": 1}

    monkeypatch.setattr(migrations, "COPIES", {"example-1": copy_example})
    with caplog.at_level(logging.INFO, logger="app.core.migrations"):
        db.init_db()
        db.init_db()
    assert runs == [1]
    assert [r.getMessage() for r in caplog.records if r.name == "app.core.migrations"] == [
        "data migration example-1: copied {'rows': 3, 'devices': 1}",
    ]
    with eng.begin() as c:
        assert [r[0] for r in c.execute(text("SELECT name FROM datamigration"))] == ["example-1"]
