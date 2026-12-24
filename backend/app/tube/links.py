"""YouTube's links for "Send to car" (inbox/links.py)."""

from app.inbox.links import YOUTUBE
from app.inbox.ports import LinkCard, NotAVideoError
from app.tube.service import TubeService
from app.tube.urls import parse_link, video_thumbnail


class YouTubeLinks:
    def __init__(self, tube: TubeService) -> None:
        self._tube = tube

    async def resolve(self, url: str) -> LinkCard | None:
        """TubeUnavailableError (private, removed, the bot check) when YouTube won't say."""
        found = parse_link(url)
        if found is None:
            return None
        kind, video_id = found
        if kind != "video":
            raise NotAVideoError(kind)
        card = (await self._tube.video(video_id)).card
        return LinkCard(
            source=YOUTUBE, id=card.id, title=card.title, channel=card.channel_name, channel_id=card.channel_id,
            duration_seconds=card.duration_seconds, thumbnail_url=video_thumbnail(card.id),
            view_count=card.view_count, published_at=card.published_at, is_live=card.is_live,
        )
