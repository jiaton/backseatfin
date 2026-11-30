"""Types shared by every domain's API schemas."""

from datetime import datetime, timezone
from typing import Annotated

from pydantic import AfterValidator


def as_utc(value: datetime) -> datetime:
    """A naive datetime is UTC (SQLite hands back what was stored as UTC without its
    offset); an aware one is converted."""
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


UTC = AfterValidator(as_utc)

# Every datetime an API response carries. It always goes out with its offset ("…Z"):
# a browser reads an ISO string without one as *local* time, hours off.
UtcDatetime = Annotated[datetime, UTC]
