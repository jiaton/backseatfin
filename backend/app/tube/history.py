"""A profile's own watch history, with resume positions."""

from collections.abc import Collection, Sequence
from datetime import timedelta

from sqlmodel import Session, col, delete, select

from app.tube.models import PER_PROFILE, ProfileWatched, utcnow
from app.tube.ports import VideoCard

# Under this many seconds left, a video counts as watched (credits, end screens).
FINISHED_TAIL_S = 30
HISTORY_LIMIT = 200
# "Continue watching": unfinished, past the first seconds, recent, not hidden.
CONTINUE_MIN_S = 10
CONTINUE_DAYS = 14


class TubeHistory:
    # --- watching -----------------------------------------------------------------------

    def record_progress(
        self, session: Session, profile_id: int, card: VideoCard, position: float, duration: float | None,
    ) -> ProfileWatched:
        row = session.get(ProfileWatched, (profile_id, card.id)) or ProfileWatched(
            profile_id=profile_id, video_id=card.id, title=card.title,
        )
        row.title = card.title
        row.channel_id = card.channel_id
        row.channel_name = card.channel_name
        row.duration_seconds = card.duration_seconds or (int(duration) if duration else None)
        row.position_seconds = max(0.0, position)
        total = row.duration_seconds
        row.finished = bool(total) and position >= total - FINISHED_TAIL_S
        row.watched_at = utcnow()
        row.hidden_at = None  # watching it again brings it back
        session.add(row)
        session.commit()
        session.refresh(row)
        return row

    def watched(self, session: Session, profile_id: int, video_id: str) -> ProfileWatched | None:
        return session.get(ProfileWatched, (profile_id, video_id))

    def resume_position(self, session: Session, profile_id: int, video_id: str) -> float | None:
        """Where to pick a video up again: None if never played or played to the end."""
        w = session.get(ProfileWatched, (profile_id, video_id))
        return None if w is None or w.finished else w.position_seconds

    def finished_among(self, session: Session, profile_id: int, video_ids: Collection[str]) -> Sequence[str]:
        """Those watched to the end, most recently watched first."""
        return session.exec(
            select(ProfileWatched.video_id).where(col(ProfileWatched.profile_id) == profile_id)
            .where(col(ProfileWatched.finished).is_(True)).where(col(ProfileWatched.video_id).in_(video_ids))
            .order_by(col(ProfileWatched.watched_at).desc())
        ).all()

    def continue_watching(self, session: Session, profile_id: int, limit: int) -> Sequence[ProfileWatched]:
        """Unfinished, past CONTINUE_MIN_S, watched within CONTINUE_DAYS, not hidden;
        newest first."""
        return session.exec(
            select(ProfileWatched).where(col(ProfileWatched.profile_id) == profile_id)
            .where(col(ProfileWatched.finished).is_(False))
            .where(col(ProfileWatched.position_seconds) > CONTINUE_MIN_S)
            .where(col(ProfileWatched.watched_at) >= utcnow() - timedelta(days=CONTINUE_DAYS))
            .where(col(ProfileWatched.hidden_at).is_(None))
            .order_by(col(ProfileWatched.watched_at).desc()).limit(limit)
        ).all()

    def hide(self, session: Session, profile_id: int, video_id: str) -> None:
        """Off "continue watching" (stays in the history) until it's played again."""
        row = session.get(ProfileWatched, (profile_id, video_id))
        if row is not None and row.hidden_at is None:
            row.hidden_at = utcnow()
            session.add(row)
            session.commit()

    def history(self, session: Session, profile_id: int, limit: int = HISTORY_LIMIT) -> Sequence[ProfileWatched]:
        return session.exec(
            select(ProfileWatched).where(col(ProfileWatched.profile_id) == profile_id)
            .order_by(col(ProfileWatched.watched_at).desc()).limit(limit)
        ).all()

    def forget(self, session: Session, profile_id: int, video_id: str) -> None:
        if row := session.get(ProfileWatched, (profile_id, video_id)):
            session.delete(row)
            session.commit()


def delete_profile_rows(session: Session, profile_id: int) -> None:
    """Everything a removed profile had: follows, history, searches (the
    shared channel and playlist rows nobody follows any more are pruned by the caller)."""
    for model in PER_PROFILE:
        session.exec(delete(model).where(col(model.profile_id) == profile_id))
    session.commit()
