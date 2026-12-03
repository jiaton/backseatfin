"""A connected channel's name comes from the YouTube Data API, whose data may be kept 30
days without reading it again (the channel's id may stay). So the feed refresh loop
re-reads names in time, and drops the ones it couldn't."""

import logging
from datetime import timedelta

from sqlmodel import Session, col, func, select, update

from app.tube.google_ports import GoogleError
from app.tube.google_removals import DROP_AFTER_DAYS
from app.tube.google_service import GoogleActionError, GoogleService
from app.tube.models import GoogleAccount, utcnow

log = logging.getLogger(__name__)

# Re-read a name this old: the days left until DROP_AFTER_DAYS are for retries.
REFRESH_AFTER_DAYS = 25

# Accounts connected before `title_read_at` existed: their name was read on connecting.
_READ_AT = func.coalesce(col(GoogleAccount.title_read_at), col(GoogleAccount.connected_at))


async def keep_titles_current(session: Session, google: GoogleService | None) -> None:
    """`google` None (its settings were taken out): nothing to ask, old names still go."""
    if google is not None:
        await _refresh(session, google)
    session.exec(
        update(GoogleAccount).where(_READ_AT < utcnow() - timedelta(days=DROP_AFTER_DAYS))
        .where(col(GoogleAccount.channel_title) != "").values(channel_title="")
    )
    session.commit()


async def _refresh(session: Session, google: GoogleService) -> None:
    due = session.exec(
        select(GoogleAccount.profile_id).where(_READ_AT < utcnow() - timedelta(days=REFRESH_AFTER_DAYS))
        .where(col(GoogleAccount.needs_reconnect).is_(False))
    ).all()
    for profile_id in due:
        try:
            channel = await google.port.my_channel(await google.access_token(session, profile_id))
        except (GoogleActionError, GoogleError) as e:
            log.info("channel name of profile %s not re-read, trying again later: %s", profile_id, e)
            continue
        except Exception as e:  # noqa: BLE001 (a token that doesn't open, the row gone meanwhile: the loop's other work goes on)
            session.rollback()  # a failed commit leaves the session unusable until then
            log.warning("channel name of profile %s not re-read: %s", profile_id, type(e).__name__)
            continue
        # Only that channel's row: the profile may have disconnected or switched accounts meanwhile.
        session.exec(
            update(GoogleAccount).where(col(GoogleAccount.profile_id) == profile_id)
            .where(col(GoogleAccount.channel_id) == channel.id)
            .values(channel_title=channel.title, title_read_at=utcnow())
        )
        session.commit()
