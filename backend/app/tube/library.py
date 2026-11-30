"""Followed channels and their feed. Who follows is per profile (`ChannelFollow`); the
channel's uploads (`FeedVideo`) and refresh state (`Channel`) are shared, read once
whoever follows. A profile's feed = the uploads of the channels it follows."""

import asyncio
import logging
from collections.abc import Sequence
from datetime import timedelta

from sqlalchemy import func
from sqlmodel import Session, col, delete, select

from app.tube.models import Channel, ChannelFollow, FeedVideo, utcnow
from app.tube.ports import TubeUnavailableError, VideoCard
from app.tube.service import TubeService

log = logging.getLogger(__name__)

FEED_PER_CHANNEL = 15
# YouTube's channel RSS feeds fail now and then for a few minutes: try a few times.
RSS_RETRY_DELAYS_S = (0, 2, 6)
FEED_MAX_AGE = timedelta(days=60)


class NotFollowingError(Exception):
    pass


class TubeLibrary:
    def __init__(self, tube: TubeService) -> None:
        self._tube = tube

    # --- following ----------------------------------------------------------------------

    def followed(self, session: Session, profile_id: int) -> Sequence[Channel]:
        return session.exec(
            select(Channel).join(ChannelFollow, col(ChannelFollow.channel_id) == col(Channel.channel_id))
            .where(col(ChannelFollow.profile_id) == profile_id).order_by(col(Channel.name))
        ).all()

    def is_following(self, session: Session, profile_id: int, channel_id: str) -> bool:
        return session.get(ChannelFollow, (profile_id, channel_id)) is not None

    async def follow(self, session: Session, profile_id: int, channel_id: str) -> Channel:
        page = await self._tube.channel(channel_id)  # validates the id, gives the real UC id and name
        channel_id = page.channel.id
        channel = session.get(Channel, channel_id)
        if channel is None:
            channel = Channel(channel_id=channel_id, name=page.channel.name, avatar_url=page.channel.avatar_url)
            session.add(channel)
        if session.get(ChannelFollow, (profile_id, channel_id)) is None:
            session.add(ChannelFollow(profile_id=profile_id, channel_id=channel_id))
        session.commit()
        session.refresh(channel)
        if channel.last_checked_at is None:  # nobody followed it yet: read its feed now
            await self.refresh_channel(session, channel)
        return channel

    def unfollow(self, session: Session, profile_id: int, channel_id: str) -> None:
        row = session.get(ChannelFollow, (profile_id, channel_id))
        if row is None:
            raise NotFollowingError(channel_id)
        session.delete(row)
        session.commit()
        self.prune_unfollowed(session)

    def prune_unfollowed(self, session: Session) -> None:
        """Channels nobody follows any more go, with their feed."""
        followed = select(ChannelFollow.channel_id)
        session.exec(delete(FeedVideo).where(col(FeedVideo.channel_id).not_in(followed)))
        session.exec(delete(Channel).where(col(Channel.channel_id).not_in(followed)))
        session.commit()

    async def refresh_channel(self, session: Session, channel: Channel) -> None:
        """Re-read a followed channel's newest uploads into the feed. The RSS feed has
        publish dates but no durations and fails now and then (404/500 for minutes); the
        channel's video list has durations but no dates. Both are used; with only the
        list, new videos get in anyway and their dates follow on a later refresh."""
        feed: list[VideoCard] | None = None
        feed_error: TubeUnavailableError | None = None
        for delay in RSS_RETRY_DELAYS_S:
            await asyncio.sleep(delay)
            try:
                feed = await self._tube.channel_feed(channel.channel_id)
                break
            except TubeUnavailableError as e:
                feed_error = e
        listing: list[VideoCard] | None = None
        try:
            listing = (await self._tube.channel(channel.channel_id)).videos
        except TubeUnavailableError as e:
            if feed is None:
                channel.last_error = f"{feed_error}; {e}"[:500]
                channel.last_checked_at = utcnow()
                session.add(channel)
                session.commit()
                return
        durations = {v.id: v.duration_seconds for v in listing or []}
        for card in (feed if feed is not None else listing or [])[:FEED_PER_CHANNEL]:
            row = session.get(FeedVideo, card.id) or FeedVideo(video_id=card.id, channel_id=channel.channel_id, title=card.title)
            row.title = card.title
            row.channel_name = card.channel_name or channel.name
            row.published_at = card.published_at or row.published_at
            row.view_count = card.view_count if card.view_count is not None else row.view_count
            row.duration_seconds = durations.get(card.id) or card.duration_seconds or row.duration_seconds
            session.add(row)
        channel.last_error = None if feed is not None else f"no publish dates yet: {feed_error}"[:500]
        channel.last_checked_at = utcnow()
        session.add(channel)
        session.commit()

    async def refresh_all(self, session: Session) -> None:
        """Every channel at least one profile follows (the background loop)."""
        followed = select(ChannelFollow.channel_id)
        channels = session.exec(select(Channel).where(col(Channel.channel_id).in_(followed)).order_by(col(Channel.name))).all()
        for channel in channels:
            await self.refresh_channel(session, channel)
            await asyncio.sleep(1)  # be gentle with YouTube

        cutoff = utcnow() - FEED_MAX_AGE
        session.exec(delete(FeedVideo).where(func.coalesce(FeedVideo.published_at, FeedVideo.seen_at) < cutoff))
        session.commit()

    def feed(self, session: Session, profile_id: int, limit: int) -> Sequence[FeedVideo]:
        return session.exec(
            select(FeedVideo).join(ChannelFollow, col(ChannelFollow.channel_id) == col(FeedVideo.channel_id))
            .where(col(ChannelFollow.profile_id) == profile_id)
            .order_by(func.coalesce(FeedVideo.published_at, FeedVideo.seen_at).desc()).limit(limit)
        ).all()
