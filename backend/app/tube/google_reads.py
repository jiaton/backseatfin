"""Followed playlists read through Google (`ReadVia.GOOGLE`), as the database knows them:
who may see one, what it needs to be read again, and how long its data stays. Reading
them is `google_playlists.py`.

A private playlist's items and title are YouTube API data. They go at once when its
reader disconnects (or connects another account), and after DROP_AFTER_DAYS without a
read that worked. The follow stays, so the next read fills it again."""

from collections.abc import Sequence
from datetime import timedelta
from enum import Enum

from sqlmodel import Session, col, delete, select, update

from app.tube.google_ports import DROP_AFTER_DAYS
from app.tube.models import GoogleAccount, Playlist, PlaylistItem, ReadVia, utcnow

# `Playlist.last_error` when no Google account could be asked.
NO_ACCOUNT = "google"
# … when the account doesn't have the playlist, or may not read it (google_service: Reason).
NOT_ITS_OWN = ("not_found", "not_owned")


class NeedsGoogle(str, Enum):
    """What a profile has to do so a followed private playlist updates again."""

    CONNECT = "connect"
    RECONNECT = "reconnect"
    NOT_IN_ACCOUNT = "not_in_account"


def channel_of(session: Session, profile_id: int | None) -> str | None:
    """The channel connected now (read from the database, whatever the session holds)."""
    return session.exec(select(GoogleAccount.channel_id).where(col(GoogleAccount.profile_id) == profile_id)).first()


def may_see(session: Session, playlist: Playlist, profile_id: int) -> bool:
    """A private playlist is its reader's, and any profile's with the same account."""
    if playlist.read_via != ReadVia.GOOGLE or playlist.reader_profile_id == profile_id:
        return True
    channel = channel_of(session, profile_id)
    return channel is not None and channel == channel_of(session, playlist.reader_profile_id)


def visible_title(session: Session, playlist: Playlist, profile_id: int) -> str | None:
    """Its name as this profile may know it (None: private to others, or dropped)."""
    return (playlist.title or None) if may_see(session, playlist, profile_id) else None


def needs_google(session: Session, playlist: Playlist, profile_id: int) -> NeedsGoogle | None:
    if playlist.read_via != ReadVia.GOOGLE:
        return None
    account = session.get(GoogleAccount, profile_id)
    if account is None:
        return NeedsGoogle.CONNECT
    if account.needs_reconnect:
        return NeedsGoogle.RECONNECT
    if playlist.last_error in NOT_ITS_OWN or not may_see(session, playlist, profile_id):
        return NeedsGoogle.NOT_IN_ACCOUNT
    return None


def _read_by(session: Session, profile_id: int) -> Sequence[str]:
    return session.exec(
        select(Playlist.playlist_id).where(col(Playlist.read_via) == ReadVia.GOOGLE)
        .where(col(Playlist.reader_profile_id) == profile_id)
    ).all()


def _drop_data(session: Session, playlist_ids: Sequence[str]) -> None:
    session.exec(delete(PlaylistItem).where(col(PlaylistItem.playlist_id).in_(playlist_ids)))
    session.exec(update(Playlist).where(col(Playlist.playlist_id).in_(playlist_ids)).values(title=""))


def forget_reads(session: Session, profile_id: int) -> None:
    """The profile's account goes: what was read with it does too. (The caller commits.)"""
    ids = _read_by(session, profile_id)
    _drop_data(session, ids)
    session.exec(
        update(Playlist).where(col(Playlist.playlist_id).in_(ids)).values(last_error=NO_ACCOUNT, last_checked_at=None)
    )


def read_again_soon(session: Session, profile_id: int) -> None:
    """The profile (re)connected: its playlists are due at once. (The caller commits.)"""
    session.exec(
        update(Playlist).where(col(Playlist.playlist_id).in_(_read_by(session, profile_id)))
        .values(last_error=None, last_checked_at=None)
    )


def prune_reads(session: Session) -> None:
    """Data that couldn't be read again in time goes (also with Google's settings gone)."""
    _drop_data(session, session.exec(
        select(Playlist.playlist_id).where(col(Playlist.read_via) == ReadVia.GOOGLE)
        .where(col(Playlist.last_read_at) < utcnow() - timedelta(days=DROP_AFTER_DAYS))
    ).all())
    session.commit()
