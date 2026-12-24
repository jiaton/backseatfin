"""Every datetime the API returns carries its offset (UtcDatetime). A naive ISO string is
read by browsers as local time: in the car, hours off."""

import types
from datetime import datetime, timedelta, timezone
from typing import Annotated, Union, get_args, get_origin

from fastapi.routing import APIRoute
from pydantic import BaseModel

from app.core.types import UTC, as_utc
from app.inbox.schemas import InboxItemOut, InboxVideoOut
from app.main import app
from tests.profile_helpers import add_friend
from tests.test_tube_service import VID


def _bare_datetimes(tp, metadata=()) -> bool:
    """Whether a type has a datetime somewhere that isn't a UtcDatetime."""
    if get_origin(tp) is Annotated:
        base, *meta = get_args(tp)
        return _bare_datetimes(base, meta)
    if tp is datetime:
        return UTC not in metadata
    if get_origin(tp) in (Union, types.UnionType, list, tuple, dict, set):
        return any(_bare_datetimes(a) for a in get_args(tp))
    return False


def _models(tp, seen: set[type]) -> None:
    """The pydantic models reachable from a type (fields, lists, unions)."""
    if isinstance(tp, type) and issubclass(tp, BaseModel):
        if tp in seen:
            return
        seen.add(tp)
        for f in tp.model_fields.values():
            _models(f.annotation, seen)
        return
    for a in get_args(tp):
        _models(a, seen)


def _api_routes(routes):
    """Every APIRoute, through included routers (FastAPI wraps them: `original_router`)
    and mounts."""
    for r in routes:
        if isinstance(r, APIRoute):
            yield r
        elif (inner := getattr(r, "original_router", None) or r) is not r or hasattr(r, "routes"):
            yield from _api_routes(getattr(inner, "routes", []))


def _response_models() -> set[type]:
    seen: set[type] = set()
    for route in _api_routes(app.routes):
        if route.response_model is not None:
            _models(route.response_model, seen)
    return seen


def test_no_response_field_is_a_bare_datetime():
    models = _response_models()
    assert len(models) > 20  # the walk found the API's schemas
    bare = [
        f"{m.__module__}.{m.__name__}.{name}"
        for m in models
        for name, f in m.model_fields.items()
        if _bare_datetimes(f.annotation, f.metadata)
    ]
    assert bare == [], "use app.core.types.UtcDatetime for these"


def test_the_walk_would_catch_one():
    class Sneaky(BaseModel):
        at: datetime | None = None

    assert _bare_datetimes(Sneaky.model_fields["at"].annotation, Sneaky.model_fields["at"].metadata)


def test_naive_means_utc_and_aware_is_converted():
    pacific = timezone(timedelta(hours=-8))
    assert as_utc(datetime(2026, 11, 30, 8, 40)) == datetime(2026, 11, 30, 8, 40, tzinfo=timezone.utc)
    assert as_utc(datetime(2026, 11, 30, 0, 40, tzinfo=pacific)) == datetime(2026, 11, 30, 8, 40, tzinfo=timezone.utc)


def test_a_naive_value_goes_out_as_utc_with_its_offset():
    # How a datetime reaches a response today is aware (SQLModel's UTCDateTime column
    # type, aware parsers); this is what stops a naive one (a plain DateTime column, a
    # SQLModel change, a value built by hand) from going out as browser-local time.
    item = InboxItemOut(video=InboxVideoOut(source="youtube", id=VID, title="A made-up video"), sent_at=datetime(2026, 11, 30, 8, 40), dismissed=False)
    assert '"sent_at":"2026-11-30T08:40:00Z"' in item.model_dump_json()


def test_returned_timestamps_carry_their_offset(owner_client):
    phone, _ = add_friend(owner_client)
    sent = phone.post("/api/inbox/send", json={"url": f"https://youtu.be/{VID}"})
    assert sent.status_code == 200
    # Read back from SQLite (naive there), not just echoed from memory.
    stamp = phone.get("/api/inbox").json()["items"][0]["sent_at"]
    assert stamp.endswith(("Z", "+00:00")), stamp
    devices = owner_client.get("/api/auth/devices").json()
    assert devices and all(d["last_seen_at"].endswith(("Z", "+00:00")) for d in devices), devices
