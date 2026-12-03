from sqlalchemy import create_engine, text

import app.core.db as db


def test_ensure_column_adds_a_missing_column_to_an_old_table(tmp_path, monkeypatch):
    eng = create_engine(f"sqlite:///{tmp_path}/old.db")
    with eng.begin() as c:
        c.execute(text("CREATE TABLE thing (id INTEGER PRIMARY KEY, name TEXT)"))
        c.execute(text("INSERT INTO thing (name) VALUES ('old')"))
    monkeypatch.setattr(db, "engine", eng)
    db._ensure_column("thing", "note", "TEXT NOT NULL DEFAULT ''")
    db._ensure_column("thing", "note", "TEXT NOT NULL DEFAULT ''")  # idempotent
    with eng.begin() as c:
        assert tuple(c.execute(text("SELECT name, note FROM thing")).one()) == ("old", "")


def test_tables_of_removed_features_are_dropped_and_the_rest_kept(tmp_path, monkeypatch):
    eng = create_engine(f"sqlite:///{tmp_path}/v01.db")
    with eng.begin() as c:
        for table in ("video", "playlistsource", "carreport"):
            c.execute(text(f"CREATE TABLE {table} (id INTEGER PRIMARY KEY)"))
    monkeypatch.setattr(db, "engine", eng)
    db.init_db()
    db.init_db()  # idempotent
    with eng.begin() as c:
        tables = {r[0] for r in c.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}
    assert not tables & {"video", "playlistsource", "carreport"}
    assert {"device", "profile", "profilewatched", "channelfollow"} <= tables


def test_the_watch_later_table_stays_this_release_for_a_rollback(tmp_path, monkeypatch):
    eng = create_engine(f"sqlite:///{tmp_path}/v14.db")
    monkeypatch.setattr(db, "engine", eng)
    db.init_db()
    with eng.begin() as c:
        c.execute(text("INSERT INTO profilelater (profile_id, video_id, title, added_at) VALUES (1, 'v', 'Saved', '2026-12-01 10:00:00')"))
    db.init_db()
    with eng.begin() as c:
        assert c.execute(text("SELECT title FROM profilelater")).scalar_one() == "Saved"


def test_playlists_from_before_read_via_are_read_anonymously_and_a_rollback_can_still_add_one(tmp_path, monkeypatch):
    from sqlmodel import Session

    from app.tube.models import Playlist, ReadVia

    old = create_engine(f"sqlite:///{tmp_path}/v14.db")
    with old.begin() as c:
        c.execute(text("CREATE TABLE playlist (playlist_id VARCHAR PRIMARY KEY, title VARCHAR NOT NULL, channel_name VARCHAR, "
                       "last_checked_at DATETIME, last_error VARCHAR)"))
        c.execute(text("INSERT INTO playlist (playlist_id, title) VALUES ('PLold', 'Old')"))
    for eng in (old, create_engine(f"sqlite:///{tmp_path}/fresh.db")):
        monkeypatch.setattr(db, "engine", eng)
        db.init_db()
        with eng.begin() as c:  # as the previous release does
            c.execute(text("INSERT INTO playlist (playlist_id, title) VALUES ('PLrollback', 'Added')"))
        with Session(eng) as s:
            assert s.get(Playlist, "PLrollback").read_via == ReadVia.ANONYMOUS
    with Session(old) as s:
        assert s.get(Playlist, "PLold").read_via == ReadVia.ANONYMOUS
