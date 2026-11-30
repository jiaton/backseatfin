"""One-off data copies, each run once and marked done in `DataMigration`.

"profiles-1" (the release after 1.0.2): the YouTube library from before profiles (one
household, the legacy tables in `tube/legacy_models.py`) is copied into the owner's
profile, and devices from before profiles join it. The old tables are left as they were, unused; the next release
drops them. The copy and its mark are one transaction, and a row already there is never
copied twice, so an interrupted or repeated run can't duplicate anything."""

from datetime import datetime

from sqlalchemy import Engine
from sqlmodel import Field, Session, SQLModel, col, select

from app.auth.models import Device, utcnow
from app.auth.profiles import ensure_owner
from app.tube import legacy_models as old
from app.tube.models import (
    Channel, ChannelFollow, Playlist, PlaylistFollow, ProfileLater, ProfileSearch, ProfileWatched,
)

PROFILES_1 = "profiles-1"


class DataMigration(SQLModel, table=True):
    name: str = Field(primary_key=True)
    done_at: datetime = Field(default_factory=utcnow)


def run(engine: Engine) -> None:
    with Session(engine) as session:
        if session.get(DataMigration, PROFILES_1) is None:
            _copy_into_owner(session)
            session.add(DataMigration(name=PROFILES_1))
        else:
            ensure_owner(session)  # e.g. its row deleted by hand: never run without one
        session.commit()


def _add_missing(session: Session, row: SQLModel, key: object) -> None:
    if session.get(type(row), key) is None:
        session.add(row)


def _copy_into_owner(session: Session) -> None:
    owner = ensure_owner(session).id
    assert owner is not None
    for c in session.exec(select(old.FollowedChannel)).all():
        _add_missing(session, Channel(
            channel_id=c.channel_id, name=c.name, avatar_url=c.avatar_url,
            last_checked_at=c.last_checked_at, last_error=c.last_error,
        ), c.channel_id)
        _add_missing(session, ChannelFollow(
            profile_id=owner, channel_id=c.channel_id, followed_at=c.followed_at,
        ), (owner, c.channel_id))
    for p in session.exec(select(old.FollowedPlaylist)).all():
        _add_missing(session, Playlist(
            playlist_id=p.playlist_id, title=p.title, channel_name=p.channel_name,
            last_checked_at=p.last_checked_at, last_error=p.last_error,
        ), p.playlist_id)
        _add_missing(session, PlaylistFollow(
            profile_id=owner, playlist_id=p.playlist_id, followed_at=p.followed_at,
        ), (owner, p.playlist_id))
    for w in session.exec(select(old.WatchedVideo)).all():
        _add_missing(session, ProfileWatched(profile_id=owner, **w.model_dump()), (owner, w.video_id))
    for v in session.exec(select(old.LaterVideo)).all():
        _add_missing(session, ProfileLater(profile_id=owner, **v.model_dump()), (owner, v.video_id))
    for q in session.exec(select(old.SearchQuery)).all():
        _add_missing(session, ProfileSearch(profile_id=owner, **q.model_dump()), (owner, q.query))
    for device in session.exec(select(Device).where(col(Device.profile_id).is_(None))).all():
        device.profile_id = owner
        session.add(device)
