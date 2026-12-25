"""Removing several videos at once from one of the profile's own playlists, and putting
the batch back (google_batches), against a fake YouTube playlist that keeps its order."""

import asyncio
from datetime import timedelta

import pytest
from sqlmodel import select

import app.container as container
from app.container import tube_service
from app.main import app
from app.tube.google_batches import MAX_BATCH, MAX_UNAVAILABLE, BatchProgress
from app.tube.google_ports import (
    ForbiddenError,
    GoogleUnavailableError,
    InvalidGrantError,
    NotFoundError,
    QuotaExceededError,
    RemoteItem,
)
from app.tube.google_service import GoogleActionError
from app.tube.models import PlaylistItem, PlaylistRemoval, ProfileWatched, utcnow
from app.tube.ports import VideoCard
from tests.google_helpers import MINE, OTHERS, connected, follow
from tests.profile_helpers import add_friend

A, B, C, D, E = IDS = [letter * 11 for letter in "ABCDE"]


class Remote:
    """MINE on YouTube. `errors`: (what, video) → raised instead, every time."""

    def __init__(self, fake, ids):
        self.ids = list(ids)
        self.errors: dict[tuple[str, str], Exception] = {}
        self.calls: list[tuple[str, str]] = []
        self.on_call = lambda what, video: None
        fake.list_items, fake.delete_item, fake.insert_item = self.list_items, self.delete_item, self.insert_item

    async def _call(self, what, video):
        self.calls.append((what, video))
        self.on_call(what, video)
        await asyncio.sleep(0)
        if e := self.errors.get((what, video)):
            raise e

    async def list_items(self, token, playlist_id, video_id):
        await self._call("list", video_id)
        return [RemoteItem(f"item-{video_id}", video_id, self.ids.index(video_id))] if video_id in self.ids else []

    async def delete_item(self, token, item_id):
        video = item_id.removeprefix("item-")
        await self._call("delete", video)
        self.ids.remove(video)

    async def insert_item(self, token, playlist_id, video_id, position):
        await self._call("insert", video_id)
        self.ids.insert(len(self.ids) if position is None else position, video_id)
        return "item-new"

    def did(self, what):
        return [video for w, video in self.calls if w == what]


@pytest.fixture
def remote(owner_client, google):
    connected(owner_client)
    follow(owner_client)
    remote = Remote(google[0], IDS)
    tube_service._source.playlist_videos = [VideoCard(v, f"Video {v[0]}") for v in IDS]
    assert owner_client.put(f"/api/tube/playlists/{MINE}/follow").status_code == 200
    return remote


def remove(client, ids, playlist=MINE):
    return client.post(f"/api/tube/playlists/{playlist}/items/remove", json={"video_ids": ids})


def undo(client, batch_id):
    return client.post(f"/api/tube/removals/batches/{batch_id}/undo")


def statuses(response):
    assert response.status_code == 200, response.text
    return [(r["video_id"][0], r["status"], r["reason"]) for r in response.json()["results"]]


def local(session_factory):
    with session_factory() as s:
        return {i.video_id for i in s.exec(select(PlaylistItem).where(PlaylistItem.playlist_id == MINE))}


# --- removing ---------------------------------------------------------------------------


def test_removes_each_one_and_keeps_a_record_of_the_batch(owner_client, remote, session_factory):
    r = remove(owner_client, [B, C, E])
    assert statuses(r) == [("B", "removed", None), ("C", "removed", None), ("E", "removed", None)]
    assert r.json()["stopped"] is None and r.json()["playlist_id"] == MINE
    assert remote.ids == [A, D] and local(session_factory) == {A, D}
    with session_factory() as s:
        rows = s.exec(select(PlaylistRemoval).order_by(PlaylistRemoval.id)).all()
        assert {(x.batch_id, x.state, x.auto) for x in rows} == {(r.json()["batch_id"], "done", False)}
        assert [x.position for x in rows] == [1, 1, 2]  # as it was when each one went


def test_one_that_is_gone_and_one_that_fails_do_not_stop_the_rest(owner_client, remote, session_factory):
    remote.ids.remove(A)  # taken out on the phone meanwhile
    remote.errors = {("delete", B): NotFoundError("404"), ("delete", C): GoogleUnavailableError("503")}
    r = remove(owner_client, [A, B, C, D])
    assert statuses(r) == [
        ("A", "already_gone", None), ("B", "already_gone", None), ("C", "failed", "unavailable"), ("D", "removed", None),
    ]
    assert r.json()["stopped"] is None
    assert local(session_factory) == {C, E}
    with session_factory() as s:  # Undo has only the one it took out
        assert [x.video_id for x in s.exec(select(PlaylistRemoval))] == [D]


def test_the_quota_running_out_stops_the_batch(owner_client, remote, session_factory):
    remote.errors[("delete", C)] = QuotaExceededError("403 quotaExceeded")
    r = remove(owner_client, IDS)
    assert statuses(r) == [
        ("A", "removed", None), ("B", "removed", None), ("C", "failed", "quota"), ("D", "not_tried", None), ("E", "not_tried", None),
    ]
    assert r.json()["stopped"] == "quota"
    assert remote.did("list") == [A, B, C]  # nothing asked for the rest
    assert local(session_factory) == {C, D, E}


@pytest.mark.parametrize(("error", "code", "reason"), [
    (QuotaExceededError("403 quotaExceeded"), 503, "quota"),
    (ForbiddenError("403"), 409, "not_owned"),
    (InvalidGrantError("invalid_grant"), 409, "reconnect"),
])
def test_stopped_by_the_first_video_changes_nothing_and_says_why(owner_client, remote, session_factory, error, code, reason):
    remote.errors[("list", A)] = error
    r = remove(owner_client, [A, B])
    assert (r.status_code, r.json()["detail"]["reason"]) == (code, reason)
    assert remote.ids == IDS and local(session_factory) == set(IDS)
    with session_factory() as s:
        assert s.exec(select(PlaylistRemoval)).all() == []


def test_google_not_answering_several_times_in_a_row_stops_it(owner_client, remote):
    remote.errors = {("list", v): GoogleUnavailableError("timeout") for v in IDS}
    r = remove(owner_client, IDS)
    assert (r.status_code, r.json()["detail"]["reason"]) == (503, "unavailable")
    assert len(remote.calls) == MAX_UNAVAILABLE


@pytest.mark.parametrize("ids", [
    [], [A, A], [A, "short"], [f"{i:011d}" for i in range(MAX_BATCH + 1)],
])
def test_empty_repeated_malformed_or_too_many_ids_are_422(owner_client, remote, ids):
    assert remove(owner_client, ids).status_code == 422
    assert remote.calls == []


def test_fifty_is_not_too_many(owner_client, remote):
    r = remove(owner_client, [f"{i:011d}" for i in range(MAX_BATCH)])
    assert {s for _, s, _ in statuses(r)} == {"already_gone"}


def test_only_on_a_playlist_the_account_owns(owner_client, google, remote):
    r = remove(owner_client, [A], playlist=OTHERS)
    assert (r.status_code, r.json()["detail"]["reason"]) == (409, "not_owned")
    phone, _ = add_friend(owner_client)
    r = remove(phone, [A])
    assert (r.status_code, r.json()["detail"]["reason"]) == (409, "not_connected")
    google[1]._access.clear()
    google[0].refresh_error = InvalidGrantError("invalid_grant")
    r = remove(owner_client, [A])
    assert (r.status_code, r.json()["detail"]["reason"]) == (409, "reconnect")
    assert remote.calls == []


def test_without_google_there_is_no_such_thing(owner_client):
    assert container.google_service is None
    assert remove(owner_client, [A]).status_code == 404
    assert undo(owner_client, "x").status_code == 404
    assert owner_client.get(f"/api/tube/playlists/{MINE}/batch").status_code == 404


def test_a_video_already_queued_to_go_is_left_to_the_queue(owner_client, remote, session_factory, owner):
    with session_factory() as s:
        s.add(PlaylistRemoval(profile_id=owner, playlist_id=MINE, video_id=B, auto=True))
        s.commit()
    r = remove(owner_client, [A, B])
    assert statuses(r) == [("A", "removed", None), ("B", "already_gone", None)]
    assert remote.did("delete") == [A]
    with session_factory() as s:
        queued = s.exec(select(PlaylistRemoval).where(PlaylistRemoval.video_id == B)).one()
        assert (queued.state, queued.batch_id) == ("pending", None)


def test_it_goes_on_when_the_browser_leaves(owner_client, remote):
    """The ASGI server says `http.disconnect` right after the request's body."""
    import json

    body = json.dumps({"video_ids": IDS}).encode()
    path = f"/api/tube/playlists/{MINE}/items/remove"
    messages = [{"type": "http.request", "body": body, "more_body": False}]

    async def receive():
        return messages.pop() if messages else {"type": "http.disconnect"}

    async def send(_):
        raise OSError("the browser is gone")

    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST", "path": path, "raw_path": path.encode(),
        "query_string": b"", "scheme": "http", "server": ("testserver", 80), "client": ("127.0.0.1", 1), "root_path": "",
        "headers": [(b"host", b"testserver"), (b"content-type", b"application/json"), (b"x-api-key", b"test-key")],
    }
    with pytest.raises(Exception):  # noqa: B017 (however Starlette words it)
        asyncio.run(app(scope, receive, send))
    assert remote.ids == []


def test_progress_while_it_runs(owner_client, google, remote, owner, session_factory):
    batches = container.playlist_batches
    seen = []
    remote.on_call = lambda what, video: seen.append((what, vars(batches.progress(owner, MINE)).copy()))
    batch_id = remove(owner_client, [A, B]).json()["batch_id"]
    assert [p for w, p in seen if w == "delete"] == [
        {"action": "removing", "done": 0, "total": 2}, {"action": "removing", "done": 1, "total": 2},
    ]
    undo(owner_client, batch_id)
    assert seen[-1] == ("insert", {"action": "restoring", "done": 1, "total": 2})
    r = owner_client.get(f"/api/tube/playlists/{MINE}/batch")
    assert r.status_code == 200 and r.json() is None


def test_progress_from_the_question_whose_it_is_on(owner_client, remote, owner, monkeypatch):
    batches, seen = container.playlist_batches, []
    check = batches._removals.check_owned

    async def checking(*args):
        seen.append(vars(batches.progress(owner, args[2])).copy())
        await check(*args)

    monkeypatch.setattr(batches._removals, "check_owned", checking)
    assert remove(owner_client, [A, B]).status_code == 200
    assert remove(owner_client, [C], playlist=OTHERS).status_code == 409
    assert seen == [{"action": "removing", "done": 0, "total": 2}, {"action": "removing", "done": 0, "total": 1}]
    assert batches.progress(owner, MINE) is None and batches.progress(owner, OTHERS) is None  # over, refused


def test_a_refused_batch_leaves_the_running_ones_progress(session_factory, remote, owner, monkeypatch):
    batches = container.playlist_batches
    running = batches._progress[(owner, MINE)] = BatchProgress("removing", 1, 3)

    async def refused(*_):
        raise GoogleActionError("not_owned", "x")

    monkeypatch.setattr(batches._removals, "check_owned", refused)
    try:
        with session_factory() as s, pytest.raises(GoogleActionError):
            asyncio.run(batches.remove(s, owner, MINE, [A]))
        assert batches.progress(owner, MINE) is running
    finally:
        batches._progress.clear()


# --- putting it back --------------------------------------------------------------------


@pytest.mark.parametrize("order", [[B, C, E], [E, C, B], [C, E, B], IDS])
def test_undo_puts_every_video_back_where_it_was(owner_client, remote, session_factory, order):
    batch_id = remove(owner_client, order).json()["batch_id"]
    r = undo(owner_client, batch_id)
    assert {s for _, s, _ in statuses(r)} == {"restored"} and r.json()["stopped"] is None
    assert remote.ids == IDS
    assert remote.did("insert") == order[::-1]
    assert local(session_factory) == set(IDS)
    undo(owner_client, batch_id)  # twice: nothing more happens
    assert remote.ids == IDS


def test_undo_does_not_add_what_was_already_gone(owner_client, remote):
    remote.ids.remove(A)
    batch_id = remove(owner_client, [A, B]).json()["batch_id"]
    assert statuses(undo(owner_client, batch_id)) == [("B", "restored", None)]
    assert remote.ids == [B, C, D, E]


def test_the_quota_running_out_during_undo_says_what_is_left_and_the_rest_works_later(owner_client, remote, session_factory):
    batch_id = remove(owner_client, [A, B, C]).json()["batch_id"]
    remote.errors[("insert", B)] = QuotaExceededError("403 quotaExceeded")
    r = undo(owner_client, batch_id)
    assert statuses(r) == [("C", "restored", None), ("B", "failed", "quota"), ("A", "not_tried", None)]
    assert r.json()["stopped"] == "quota"
    assert local(session_factory) == {C, D, E}
    remote.errors.clear()
    assert {s for _, s, _ in statuses(undo(owner_client, batch_id))} == {"restored"}
    assert remote.ids == IDS


def test_undo_with_no_quota_at_all_is_503(owner_client, remote):
    batch_id = remove(owner_client, [A, B]).json()["batch_id"]
    remote.errors[("insert", B)] = QuotaExceededError("403 quotaExceeded")
    r = undo(owner_client, batch_id)
    assert (r.status_code, r.json()["detail"]["reason"]) == (503, "quota")


def test_nobody_else_can_undo_a_batch(owner_client, remote):
    batch_id = remove(owner_client, [A]).json()["batch_id"]
    phone, _ = add_friend(owner_client)
    assert undo(phone, batch_id).status_code == 404
    assert undo(owner_client, "nope").status_code == 404
    assert A not in remote.ids


# --- asked again, because an answer was lost ------------------------------------------------


def _next(client, kind, after):
    tube_service._playlists.drop(MINE)
    r = client.get("/api/tube/next", params={"list": f"{kind}:{MINE}", "after": after})
    assert r.status_code == 200, r.text
    return r.json() and r.json()["id"]


def _on_youtube(remote):
    tube_service._source.playlist_videos = [VideoCard(v, f"Video {v[0]}") for v in remote.ids]


def _by_hand(client, video):
    r = client.delete(f"/api/tube/playlists/{MINE}/items/{video}")
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _seen(session_factory):
    with session_factory() as s:
        return {i.video_id: i.seen_at for i in s.exec(select(PlaylistItem).where(PlaylistItem.playlist_id == MINE))}


def test_removed_again_by_hand_is_the_same_removal(owner_client, remote, session_factory):
    """The answer to the first one was lost. A second record would know no position, and
    be the newer one: Undo put the video at the end, and /next didn't know it."""
    seen = _seen(session_factory)
    after = {kind: _next(owner_client, kind, B) for kind in ("shelf", "playlist")}
    assert after["playlist"] == C and after["shelf"]
    first = _by_hand(owner_client, B)
    _on_youtube(remote)
    assert _by_hand(owner_client, B) == first
    assert {kind: _next(owner_client, kind, B) for kind in after} == after
    with session_factory() as s:
        assert [(x.id, x.state, x.position) for x in s.exec(select(PlaylistRemoval))] == [(first, "done", 1)]
    assert owner_client.post(f"/api/tube/removals/{first}/undo").json()["state"] == "undone"
    assert remote.ids == IDS and _seen(session_factory) == seen


@pytest.mark.parametrize("arrived", [True, False])
def test_removed_again_after_an_undo_whose_answer_was_lost(owner_client, remote, session_factory, arrived):
    seen = _seen(session_factory)
    after = {kind: _next(owner_client, kind, B) for kind in ("shelf", "playlist")}
    first = _by_hand(owner_client, B)
    if arrived:
        owner_client.post(f"/api/tube/removals/{first}/undo")
    again = _by_hand(owner_client, B)
    assert (again == first) is not arrived  # back in the list: a new removal
    _on_youtube(remote)
    assert {kind: _next(owner_client, kind, B) for kind in after} == after
    owner_client.post(f"/api/tube/removals/{again}/undo")
    assert remote.ids == IDS and _seen(session_factory) == seen


def test_only_this_playlists_and_this_profiles_removals_count(owner_client, remote, session_factory, owner):
    _, friend = add_friend(owner_client)
    with session_factory() as s:
        for profile, playlist in ((friend, MINE), (owner, OTHERS)):
            s.add(PlaylistRemoval(profile_id=profile, playlist_id=playlist, video_id=B, state="done", playlist_item_id="x", position=4))
        s.commit()
        others = {x.id for x in s.exec(select(PlaylistRemoval))}
    remote.ids.remove(B)  # on the phone: nothing here knows where it was
    assert _by_hand(owner_client, B) not in others


def test_a_batch_asked_again_leaves_the_first_ones_records_alone(owner_client, remote, session_factory):
    first = remove(owner_client, [B, C]).json()["batch_id"]
    _on_youtube(remote)
    after = {kind: _next(owner_client, kind, C) for kind in ("shelf", "playlist")}
    assert after == {"shelf": A, "playlist": D}  # the shelf: newest first, and B is gone too
    r = remove(owner_client, [B, C])
    assert statuses(r) == [("B", "already_gone", None), ("C", "already_gone", None)]
    assert {kind: _next(owner_client, kind, C) for kind in after} == after
    with session_factory() as s:
        assert {(x.batch_id, x.position) for x in s.exec(select(PlaylistRemoval))} == {(first, 1)}
    _by_hand(owner_client, C)  # by hand too: still the batch's
    undo(owner_client, first)
    assert remote.ids == IDS


# --- the playlist's page ----------------------------------------------------------------


def _finish(session_factory, profile_id, *videos):
    """Watched to the end, the first one most recently."""
    with session_factory() as s:
        for i, v in enumerate(videos):
            s.add(ProfileWatched(profile_id=profile_id, video_id=v, title=v, finished=True, watched_at=utcnow() - timedelta(hours=i)))
        s.commit()


def test_the_page_says_whose_it_is_and_what_was_watched_newest_first(owner_client, remote, session_factory, owner):
    _finish(session_factory, owner, D, A, "zzzzzzzzzzz")
    with session_factory() as s:
        s.add(ProfileWatched(profile_id=owner, video_id=B, title="half", position_seconds=60))
        s.commit()
    page = owner_client.get(f"/api/tube/playlists/{MINE}").json()
    assert page["owned"] is True and page["finished"] == [D, A]
    assert owner_client.get(f"/api/tube/playlists/{OTHERS}").json()["owned"] is False
    phone, _ = add_friend(owner_client)
    theirs = phone.get(f"/api/tube/playlists/{MINE}").json()
    assert theirs["owned"] is False and theirs["finished"] == []


def test_the_page_is_read_again_after_a_change_and_hides_what_is_queued(owner_client, remote, session_factory, owner):
    def page():
        tube_service._source.playlist_videos = [VideoCard(v, v) for v in remote.ids]
        return [v["id"] for v in owner_client.get(f"/api/tube/playlists/{MINE}").json()["videos"]]

    assert page() == IDS
    batch_id = remove(owner_client, [A, B]).json()["batch_id"]
    assert page() == [C, D, E]
    undo(owner_client, batch_id)
    assert page() == IDS
    removal = owner_client.delete(f"/api/tube/playlists/{MINE}/items/{C}").json()
    assert page() == [A, B, D, E]
    owner_client.post(f"/api/tube/removals/{removal['id']}/undo")
    with session_factory() as s:
        s.add(PlaylistRemoval(profile_id=owner, playlist_id=MINE, video_id=E, auto=True))
        s.commit()
    assert page() == [A, B, C, D]


def test_an_old_database_gets_the_batch_column(tmp_path, monkeypatch):
    from sqlalchemy import create_engine, inspect, text
    from sqlmodel import SQLModel

    import app.core.db as db

    eng = create_engine(f"sqlite:///{tmp_path}/old.db")
    SQLModel.metadata.create_all(eng)
    with eng.begin() as c:
        c.execute(text("ALTER TABLE playlistremoval DROP COLUMN batch_id"))
    monkeypatch.setattr(db, "engine", eng)
    db.init_db()
    assert "batch_id" in {c["name"] for c in inspect(eng).get_columns("playlistremoval")}
