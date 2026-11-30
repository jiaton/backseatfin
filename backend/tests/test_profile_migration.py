"""The one-off copy of a pre-profile (1.0) database into the owner's profile."""

from sqlalchemy import create_engine, text

import app.core.db as db

# The 1.0 schema of the tables involved, as SQLModel created them, with made-up rows.
OLD_SCHEMA = [
    """CREATE TABLE device (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, token_hash VARCHAR NOT NULL UNIQUE,
       user_agent VARCHAR NOT NULL, created_at DATETIME NOT NULL, last_seen_at DATETIME NOT NULL, revoked_at DATETIME)""",
    """CREATE TABLE followedchannel (channel_id VARCHAR PRIMARY KEY, name VARCHAR NOT NULL, avatar_url VARCHAR,
       followed_at DATETIME NOT NULL, last_checked_at DATETIME, last_error VARCHAR)""",
    """CREATE TABLE feedvideo (video_id VARCHAR PRIMARY KEY, channel_id VARCHAR NOT NULL, channel_name VARCHAR,
       title VARCHAR NOT NULL, published_at DATETIME, seen_at DATETIME NOT NULL, duration_seconds INTEGER,
       view_count INTEGER)""",
    """CREATE TABLE watchedvideo (video_id VARCHAR PRIMARY KEY, title VARCHAR NOT NULL, channel_id VARCHAR,
       channel_name VARCHAR, duration_seconds INTEGER, position_seconds FLOAT NOT NULL, finished BOOLEAN NOT NULL,
       watched_at DATETIME NOT NULL)""",
    """CREATE TABLE latervideo (video_id VARCHAR PRIMARY KEY, title VARCHAR NOT NULL, channel_id VARCHAR,
       channel_name VARCHAR, duration_seconds INTEGER, added_at DATETIME NOT NULL)""",
    """CREATE TABLE followedplaylist (playlist_id VARCHAR PRIMARY KEY, title VARCHAR NOT NULL, channel_name VARCHAR,
       followed_at DATETIME NOT NULL, last_checked_at DATETIME, last_error VARCHAR)""",
    """CREATE TABLE playlistitem (playlist_id VARCHAR NOT NULL, video_id VARCHAR NOT NULL, title VARCHAR NOT NULL,
       channel_id VARCHAR, channel_name VARCHAR, duration_seconds INTEGER, seen_at DATETIME NOT NULL,
       PRIMARY KEY (playlist_id, video_id))""",
    """CREATE TABLE searchquery (query VARCHAR PRIMARY KEY, count INTEGER NOT NULL, last_at DATETIME NOT NULL)""",
]
T = "'2026-10-01 12:00:00.000000'"
OLD_ROWS = [
    f"INSERT INTO device VALUES (1, 'Phone', 'h1', 'ua', {T}, {T}, NULL)",
    f"INSERT INTO device VALUES (2, 'Car', 'h2', 'ua', {T}, {T}, NULL)",
    f"INSERT INTO followedchannel VALUES ('UCaaaaaaaaaaaaaaaaaaaaaa', 'Example Channel', NULL, {T}, {T}, NULL)",
    f"INSERT INTO feedvideo VALUES ('feed0000001', 'UCaaaaaaaaaaaaaaaaaaaaaa', 'Example Channel', 'New', {T}, {T}, 60, 5)",
    f"INSERT INTO watchedvideo VALUES ('watched0001', 'Half seen', NULL, NULL, 600, 300.0, 0, {T})",
    f"INSERT INTO watchedvideo VALUES ('watched0002', 'Seen', NULL, NULL, 600, 599.0, 1, {T})",
    f"INSERT INTO latervideo VALUES ('later000001', 'For later', NULL, NULL, 120, {T})",
    f"INSERT INTO followedplaylist VALUES ('PLexample0000000000', 'Car list', 'Someone', {T}, {T}, NULL)",
    f"INSERT INTO playlistitem VALUES ('PLexample0000000000', 'item0000001', 'Item', NULL, NULL, 30, {T})",
    f"INSERT INTO searchquery VALUES ('open movie', 3, {T})",
]
OLD_TABLES = ("followedchannel", "watchedvideo", "latervideo", "followedplaylist", "searchquery")


def _rows(conn, sql: str) -> list[tuple]:
    return [tuple(r) for r in conn.execute(text(sql))]


def test_a_pre_profile_database_moves_into_the_owner_profile_exactly_once(tmp_path, monkeypatch):
    eng = create_engine(f"sqlite:///{tmp_path}/v10.db")
    with eng.begin() as c:
        for sql in OLD_SCHEMA + OLD_ROWS:
            c.execute(text(sql))
        before = {t: _rows(c, f"SELECT * FROM {t} ORDER BY 1") for t in OLD_TABLES}
    monkeypatch.setattr(db, "engine", eng)
    db.init_db()
    db.init_db()  # a second start copies nothing again

    with eng.begin() as c:
        owners = _rows(c, "SELECT id, name FROM profile WHERE is_owner")
        assert len(owners) == 1 and _rows(c, "SELECT count(*) FROM profile") == [(1,)]
        owner = owners[0][0]
        assert _rows(c, "SELECT id, profile_id FROM device ORDER BY id") == [(1, owner), (2, owner)]
        assert _rows(c, "SELECT profile_id, channel_id FROM channelfollow") == [(owner, "UCaaaaaaaaaaaaaaaaaaaaaa")]
        assert _rows(c, "SELECT channel_id, name, last_checked_at IS NOT NULL FROM channel") == [
            ("UCaaaaaaaaaaaaaaaaaaaaaa", "Example Channel", 1),
        ]
        assert _rows(c, "SELECT profile_id, playlist_id FROM playlistfollow") == [(owner, "PLexample0000000000")]
        assert _rows(c, "SELECT playlist_id, title FROM playlist") == [("PLexample0000000000", "Car list")]
        assert _rows(c, "SELECT profile_id, video_id, position_seconds, finished FROM profilewatched ORDER BY 2") == [
            (owner, "watched0001", 300.0, 0), (owner, "watched0002", 599.0, 1),
        ]
        assert _rows(c, "SELECT profile_id, video_id FROM profilelater") == [(owner, "later000001")]
        assert _rows(c, "SELECT profile_id, query, count FROM profilesearch") == [(owner, "open movie", 3)]
        assert _rows(c, "SELECT name FROM datamigration") == [("profiles-1",)]
        # Shared tables stay as they were; the old ones are left untouched for a release.
        assert _rows(c, "SELECT count(*) FROM feedvideo") == [(1,)] and _rows(c, "SELECT count(*) FROM playlistitem") == [(1,)]
        assert {t: _rows(c, f"SELECT * FROM {t} ORDER BY 1") for t in OLD_TABLES} == before


def test_a_new_database_gets_an_owner_profile_and_nothing_else(tmp_path, monkeypatch):
    eng = create_engine(f"sqlite:///{tmp_path}/new.db")
    monkeypatch.setattr(db, "engine", eng)
    db.init_db()
    db.init_db()
    with eng.begin() as c:
        assert _rows(c, "SELECT name, is_owner FROM profile") == [("Owner", 1)]
        assert _rows(c, "SELECT count(*) FROM profilewatched") == [(0,)]
