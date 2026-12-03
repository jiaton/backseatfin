"""Following and reading a profile's own playlists with its Google account, against fake
ports (never the real Google or YouTube)."""

import asyncio
import logging
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from sqlmodel import Session, SQLModel, create_engine, select

from app.container import playlist_library, tube_service
from app.tube import google_crypto
from app.tube.google_adapter import PAGE, HttpYouTubeAccount
from app.tube.google_playlists import MINE_TTL_S
from app.tube.google_ports import (
    DROP_AFTER_DAYS, GoogleChannel, GoogleUnavailableError, InvalidGrantError, OwnPlaylist, OwnPlaylistItem,
    PlaylistPrivacy, QuotaExceededError,
)
from app.tube.google_reads import forget_reads
from app.tube.google_removals import prune_removals
from app.tube.legacy import ProfileLater
from app.tube.models import GoogleAccount, Playlist, PlaylistFollow, PlaylistItem, PlaylistRemoval, ProfileSearch, ReadVia
from app.tube.ports import TubeUnavailableError
from tests.google_helpers import KEY, MINE, OTHERS, REFRESH, SECOND, connected, one_loop_run
from tests.profile_helpers import add_friend

PRIVATE = "PLprivate000000000000004"
A, B, C = "aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"
T = datetime(2026, 11, 1, 12, tzinfo=timezone.utc)


def _own(pid, privacy=PlaylistPrivacy.PRIVATE, title="Road trip"):
    return OwnPlaylist(pid, title, privacy, item_count=2, thumbnail_url="https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg")


@pytest.fixture
def mine(google):
    """The account has one private playlist, PRIVATE, which YouTube shows to nobody else."""
    fake = google[0]
    fake.playlists = [_own(MINE, PlaylistPrivacy.PUBLIC, "Public one"), _own(PRIVATE), _own(SECOND, PlaylistPrivacy.UNLISTED, "Unlisted one")]
    fake.entries[PRIVATE] = [OwnPlaylistItem(A, "First", T, "UCa", "Channel A"), OwnPlaylistItem(B, "Second", T + timedelta(days=1))]
    fake.durations = {A: 60, B: 120, C: 180}
    fake.owners[PRIVATE] = "UCmine"
    return fake


@pytest.fixture
def hidden(owner_client, monkeypatch):
    """Playlists anonymous YouTube refuses (private ones)."""
    ids = {PRIVATE}
    source = tube_service._source
    original = source.playlist

    def playlist(pid, limit):
        if pid in ids:
            raise TubeUnavailableError("This playlist is private")
        return original(pid, limit)

    monkeypatch.setattr(source, "playlist", playlist)
    return ids


def _put_follow(client, pid=PRIVATE):
    return client.put(f"/api/tube/playlists/{pid}/follow")


def _shelf(client, pid=PRIVATE):
    return next((s for s in client.get("/api/tube/home").json()["playlists"] if s["playlist"]["id"] == pid), None)


def _refresh(session_factory, pid=PRIVATE):
    with session_factory() as s:
        asyncio.run(playlist_library.refresh_playlist(s, s.get(Playlist, pid)))


def _row(session_factory, pid=PRIVATE):
    with session_factory() as s:
        return s.get(Playlist, pid)


def _items(session_factory, pid=PRIVATE):
    with session_factory() as s:
        return {i.video_id: i for i in s.exec(select(PlaylistItem).where(PlaylistItem.playlist_id == pid)).all()}


# --- the picker ---------------------------------------------------------------------------


def test_the_picker_lists_own_playlists_followed_first_with_their_switches(owner_client, mine, hidden, google):
    connected(owner_client)
    assert _put_follow(owner_client, SECOND).status_code == 200
    owner_client.put(f"/api/tube/playlists/{SECOND}/remove-after-play", json={"enabled": True})
    out = owner_client.get("/api/google/playlists").json()
    assert [(p["playlist_id"], p["privacy"], p["following"], p["remove_after_play"]) for p in out] == [
        (SECOND, "unlisted", True, True), (MINE, "public", False, False), (PRIVATE, "private", False, False),
    ]
    assert out[2] == {
        "playlist_id": PRIVATE, "title": "Road trip", "privacy": "private", "item_count": 2,
        "thumbnail_url": "https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg", "following": False, "remove_after_play": False,
    }


def test_the_picker_is_cached_but_following_is_not(owner_client, mine, hidden, google):
    clock = google[3]
    connected(owner_client)
    _put_follow(owner_client)
    calls = mine.mine_calls
    assert owner_client.get("/api/google/playlists").json()[0]["playlist_id"] == PRIVATE  # followed: first now
    assert mine.mine_calls == calls
    clock.now += MINE_TTL_S + 1
    owner_client.get("/api/google/playlists")
    assert mine.mine_calls == calls + 1
    mine.channel = GoogleChannel("UCother", "Another account")
    mine.playlists = []
    connected(owner_client)  # never the other account's list from the cache
    assert owner_client.get("/api/google/playlists").json() == []


def test_the_picker_says_why_it_cannot_list(owner_client, mine, google):
    clock = google[3]

    def refused():
        r = owner_client.get("/api/google/playlists")
        return r.status_code, r.json()["detail"]["reason"]

    assert refused() == (409, "not_connected")
    connected(owner_client)
    mine.read_error = QuotaExceededError("403 quotaExceeded")
    assert refused() == (503, "quota")
    clock.now += 7200
    mine.refresh_error = InvalidGrantError("400 invalid_grant")
    assert refused() == (409, "reconnect")


def test_without_google_the_picker_is_404(owner_client):
    assert owner_client.get("/api/google/playlists").status_code == 404


# --- following ------------------------------------------------------------------------------


def test_an_own_private_playlist_is_read_with_google(owner_client, mine, hidden, google, session_factory, owner):
    mine.entries[PRIVATE].append(OwnPlaylistItem(C, "Gone from YouTube", T))
    del mine.durations[C]
    connected(owner_client)
    assert _put_follow(owner_client).json()["title"] == "Road trip"
    row = _row(session_factory)
    assert (row.read_via, row.reader_profile_id) == (ReadVia.GOOGLE, owner)
    items = _items(session_factory)
    assert set(items) == {A, B}  # no duration = YouTube doesn't have the video
    assert (items[A].duration_seconds, items[A].channel_name) == (60, "Channel A")
    assert items[A].seen_at == T and items[B].seen_at == T + timedelta(days=1)  # when they were added
    shelf = _shelf(owner_client)
    assert [v["id"] for v in shelf["videos"]] == [B, A] and shelf["needs_google"] is None
    assert shelf["is_private"]
    # It works like any other: its page, what plays next, its switch.
    assert [v["id"] for v in owner_client.get(f"/api/tube/playlists/{PRIVATE}").json()["videos"]] == [A, B]
    nxt = lambda kind, after: owner_client.get("/api/tube/next", params={"list": f"{kind}:{PRIVATE}", "after": after}).json()["id"]
    assert (nxt("playlist", A), nxt("shelf", B)) == (B, A)
    assert owner_client.put(f"/api/tube/playlists/{PRIVATE}/remove-after-play", json={"enabled": True}).json()["owned"]


def test_own_public_and_unlisted_playlists_stay_anonymous(owner_client, mine, hidden, google, session_factory):
    connected(owner_client)
    for pid in (MINE, SECOND, OTHERS):
        assert _put_follow(owner_client, pid).status_code == 200
        row = _row(session_factory, pid)
        assert (row.read_via, row.reader_profile_id) == (ReadVia.ANONYMOUS, None)


def test_someone_elses_private_playlist_is_refused_also_once_its_owner_follows_it(
    owner_client, mine, hidden, google, session_factory,
):
    phone, friend = add_friend(owner_client)
    assert _put_follow(phone).status_code == 404
    connected(owner_client)
    _put_follow(owner_client)
    assert _put_follow(phone).status_code == 404
    mine.channel, mine.playlists = GoogleChannel("UCfriend", "Friend"), []
    connected(phone)
    assert _put_follow(phone).status_code == 404  # with an account of their own, too
    assert phone.get(f"/api/tube/playlists/{PRIVATE}").status_code == 404
    with session_factory() as s:
        assert s.get(PlaylistFollow, (friend, PRIVATE)) is None


def test_a_playlist_made_private_a_moment_ago_can_be_followed(owner_client, mine, hidden, google, session_factory):
    connected(owner_client)
    private, mine.playlists = mine.playlists, [_own(PRIVATE, PlaylistPrivacy.PUBLIC)]
    owner_client.get("/api/google/playlists")  # cached as public
    mine.playlists = private
    assert _put_follow(owner_client).status_code == 200
    assert _row(session_factory).read_via == ReadVia.GOOGLE


def test_an_owned_playlist_made_private_switches_to_google_and_is_no_longer_others(
    owner_client, mine, hidden, google, session_factory, owner,
):
    hidden.clear()
    phone, friend = add_friend(owner_client)
    connected(owner_client)
    mine.playlists = [_own(PRIVATE, PlaylistPrivacy.PUBLIC)]
    for client in (owner_client, phone):
        assert _put_follow(client).status_code == 200
    hidden.add(PRIVATE)
    google[3].now += MINE_TTL_S + 1
    _refresh(session_factory)  # YouTube's trouble, not a private playlist: nothing switches
    assert _row(session_factory).read_via == ReadVia.ANONYMOUS and "private" in _row(session_factory).last_error
    mine.playlists = [_own(PRIVATE)]
    google[3].now += MINE_TTL_S + 1
    _refresh(session_factory)
    row = _row(session_factory)
    assert (row.read_via, row.reader_profile_id, row.last_error) == (ReadVia.GOOGLE, owner, None)
    assert [v["id"] for v in _shelf(owner_client)["videos"]] == [B, A]
    assert _shelf(phone) is None


def test_a_private_playlist_made_public_is_read_anonymously_again(owner_client, mine, hidden, google, session_factory):
    connected(owner_client)
    _put_follow(owner_client)
    mine.playlists = [_own(PRIVATE, PlaylistPrivacy.UNLISTED)]
    google[3].now += MINE_TTL_S + 1
    _refresh(session_factory)  # anonymous YouTube doesn't have it yet
    assert _row(session_factory).read_via == ReadVia.GOOGLE
    hidden.clear()
    _refresh(session_factory)
    row = _row(session_factory)
    assert (row.read_via, row.reader_profile_id, row.title) == (ReadVia.ANONYMOUS, None, "Car list")


def test_a_friend_keeps_a_playlist_made_public_while_the_owners_list_is_still_cached(
    owner_client, mine, hidden, google, session_factory,
):
    """Regression: the picker's 5-minute cache said "private", and following removed the friend's follow."""
    phone, _ = add_friend(owner_client)
    connected(owner_client)
    owner_client.get("/api/google/playlists")  # cached as private
    mine.playlists = [_own(PRIVATE, PlaylistPrivacy.PUBLIC)]
    hidden.clear()
    assert _put_follow(phone).status_code == 200
    assert _put_follow(owner_client).status_code == 200
    assert _shelf(phone) is not None and _row(session_factory).read_via == ReadVia.ANONYMOUS


def test_a_failed_read_takes_no_follow_away_on_the_cached_lists_word(owner_client, mine, hidden, google, session_factory):
    hidden.clear()
    phone, _ = add_friend(owner_client)
    for client in (owner_client, phone):
        _put_follow(client)
    connected(owner_client)
    owner_client.get("/api/google/playlists")  # cached as private
    mine.playlists = [_own(PRIVATE, PlaylistPrivacy.PUBLIC)]
    hidden.add(PRIVATE)  # YouTube's trouble
    _refresh(session_factory)
    assert _shelf(phone) is not None and _row(session_factory).read_via == ReadVia.ANONYMOUS


@pytest.mark.parametrize(("error", "reason"), [(QuotaExceededError("403"), "quota"), (GoogleUnavailableError("503"), "unavailable")])
def test_following_a_private_playlist_while_google_cannot_say_is_503_not_404(owner_client, mine, hidden, google, error, reason):
    connected(owner_client)
    mine.read_error = error
    r = _put_follow(owner_client)
    assert r.status_code == 503 and r.json()["detail"]["reason"] == reason
    assert _put_follow(owner_client, OTHERS).status_code == 200  # anyone can read this one: no Google needed


# --- reading --------------------------------------------------------------------------------


def test_a_re_read_takes_changes_and_keeps_pending_removals_out(owner_client, mine, hidden, google, session_factory, owner):
    connected(owner_client)
    _put_follow(owner_client)
    with session_factory() as s:
        s.add(PlaylistRemoval(profile_id=owner, playlist_id=PRIVATE, video_id=B))
        s.commit()
    added = T + timedelta(days=9)
    mine.entries[PRIVATE] = [OwnPlaylistItem(v, v, added) for v in (B, C, C)]  # one is in there twice
    _refresh(session_factory)
    items = _items(session_factory)
    assert set(items) == {C} and items[C].seen_at == added


@pytest.mark.parametrize("error", [QuotaExceededError("403 quotaExceeded"), GoogleUnavailableError("503")])
def test_quota_and_outages_keep_what_there_is_and_are_tried_again(owner_client, mine, hidden, google, session_factory, error):
    connected(owner_client)
    _put_follow(owner_client)
    google[3].now += MINE_TTL_S + 1
    mine.read_error = error
    _refresh(session_factory)
    assert _row(session_factory).last_error in ("quota", "unavailable")
    shelf = _shelf(owner_client)
    assert len(shelf["videos"]) == 2 and shelf["needs_google"] is None
    mine.read_error = None
    _refresh(session_factory)
    assert _row(session_factory).last_error is None


# --- Google gone ------------------------------------------------------------------------------


def test_disconnecting_deletes_what_google_gave_and_reconnecting_fills_it_again(
    owner_client, mine, hidden, google, session_factory, owner,
):
    connected(owner_client)
    _put_follow(owner_client)
    _put_follow(owner_client, MINE)
    with session_factory() as s:  # still waiting: not put back on a private shelf
        s.add(PlaylistRemoval(profile_id=owner, playlist_id=PRIVATE, video_id=C, title="Waiting"))
        s.commit()
    assert owner_client.post("/api/google/disconnect").status_code == 204
    assert _items(session_factory) == {} and len(_items(session_factory, MINE)) == 2  # the public one stays
    row = _row(session_factory)
    assert (row.title, row.last_error, row.read_via) == ("", "google", ReadVia.GOOGLE)
    shelf = _shelf(owner_client)
    assert shelf["videos"] == [] and shelf["needs_google"] == "connect" and shelf["playlist"]["title"] is None
    following = {p["id"]: p for p in owner_client.get("/api/tube/following").json()["playlists"]}
    assert (following[PRIVATE]["needs_google"], following[PRIVATE]["title"]) == ("connect", None)
    assert following[MINE]["needs_google"] is None
    assert owner_client.get(f"/api/tube/playlists/{PRIVATE}").json()["videos"] == []
    connected(owner_client)
    shelf = _shelf(owner_client)
    assert len(shelf["videos"]) == 2 and shelf["needs_google"] is None and shelf["playlist"]["title"] == "Road trip"


def test_a_playlist_made_public_after_disconnecting_updates_again(owner_client, mine, hidden, google, session_factory):
    connected(owner_client)
    _put_follow(owner_client)
    owner_client.post("/api/google/disconnect")
    assert _shelf(owner_client)["needs_google"] == "connect"
    hidden.clear()
    _refresh(session_factory)
    shelf = _shelf(owner_client)
    assert len(shelf["videos"]) == 2 and shelf["needs_google"] is None and shelf["playlist"]["title"] == "Car list"
    assert _row(session_factory).read_via == ReadVia.ANONYMOUS and not shelf["is_private"]


def test_a_playlist_made_public_updates_also_with_reconnect_needed_or_another_account(
    owner_client, mine, hidden, google, session_factory,
):
    connected(owner_client)
    _put_follow(owner_client)
    google[3].now += 7200
    mine.refresh_error = InvalidGrantError("400 invalid_grant")
    _refresh(session_factory)
    assert _shelf(owner_client)["needs_google"] == "reconnect"
    hidden.clear()
    _refresh(session_factory)
    assert _shelf(owner_client)["needs_google"] is None and _row(session_factory).read_via == ReadVia.ANONYMOUS
    # Private again, and then public while another account is connected.
    hidden.add(PRIVATE)
    mine.refresh_error = None
    connected(owner_client)
    _refresh(session_factory)
    assert _row(session_factory).read_via == ReadVia.GOOGLE
    mine.channel, mine.playlists = GoogleChannel("UCother", "Another account"), []
    connected(owner_client)
    assert _shelf(owner_client)["needs_google"] == "not_in_account"
    hidden.clear()
    _refresh(session_factory)
    assert _shelf(owner_client)["needs_google"] is None


def test_a_private_playlists_name_is_kept_from_who_may_not_see_it(owner_client, mine, hidden, google, session_factory, owner):
    """Regression: the playlist's own page gave its new name to a profile that had disconnected."""
    phone, friend = add_friend(owner_client)
    for client in (owner_client, phone):
        connected(client)
        _put_follow(client)
    phone.post("/api/google/disconnect")
    mine.playlists = [_own(PRIVATE, title="Renamed since")]
    google[3].now += MINE_TTL_S + 1
    _refresh(session_factory)
    with session_factory() as s:
        for profile in (owner, friend):
            s.add(PlaylistRemoval(profile_id=profile, playlist_id=PRIVATE, video_id=A, state="done"))
        s.commit()

    def names(client):
        page = client.get(f"/api/tube/playlists/{PRIVATE}").json()
        return page["playlist"]["title"], client.get(f"/api/tube/videos/{A}/removals").json()[0]["playlist_title"]

    assert names(owner_client) == ("Renamed since", "Renamed since")
    assert names(phone) == (None, None)
    owner_client.post("/api/google/disconnect")
    assert owner_client.get(f"/api/tube/playlists/{PRIVATE}").json()["playlist"]["title"] is None  # dropped: not ""


def test_removing_a_profile_deletes_its_private_playlists(owner_client, mine, hidden, google, session_factory):
    phone, friend = add_friend(owner_client)
    connected(phone)
    _put_follow(phone)
    assert owner_client.delete(f"/api/profiles/{friend}").status_code == 204
    assert _row(session_factory) is None and _items(session_factory) == {}


def test_another_account_does_not_show_the_first_ones_playlists(owner_client, mine, hidden, google, session_factory):
    connected(owner_client)
    _put_follow(owner_client)
    mine.channel, mine.playlists = GoogleChannel("UCother", "Another account"), []
    connected(owner_client)
    assert _items(session_factory) == {}
    shelf = _shelf(owner_client)
    assert shelf["videos"] == [] and shelf["needs_google"] == "not_in_account" and shelf["playlist"]["title"] is None


def test_two_profiles_with_one_account_the_other_goes_on_reading(owner_client, mine, hidden, google, session_factory, owner):
    phone, friend = add_friend(owner_client)
    for client in (owner_client, phone):
        connected(client)
        assert _put_follow(client).status_code == 200
    assert len(_shelf(owner_client)["videos"]) == len(_shelf(phone)["videos"]) == 2
    assert phone.post("/api/google/disconnect").status_code == 204  # the one that read it last
    assert len(_shelf(owner_client)["videos"]) == 2 and _row(session_factory).reader_profile_id == owner
    shelf = _shelf(phone)
    assert shelf["videos"] == [] and shelf["needs_google"] == "connect" and shelf["playlist"]["title"] is None


def test_reads_that_keep_failing_lose_their_data_after_29_days(
    owner_client, mine, hidden, google, session_factory, monkeypatch,
):
    connected(owner_client)
    _put_follow(owner_client)
    google[3].now += 7200
    mine.refresh_error = InvalidGrantError("400 invalid_grant")

    def read_days_ago(days):
        with session_factory() as s:
            row = s.get(Playlist, PRIVATE)
            row.last_read_at = datetime.now(timezone.utc) - timedelta(days=days)
            s.add(row)
            s.commit()
        _refresh(session_factory)  # trying again doesn't count as reading
        one_loop_run(monkeypatch, session_factory)

    read_days_ago(DROP_AFTER_DAYS - 1)
    shelf = _shelf(owner_client)
    assert len(shelf["videos"]) == 2 and shelf["needs_google"] == "reconnect" and shelf["playlist"]["title"] == "Road trip"
    read_days_ago(DROP_AFTER_DAYS + 1)
    shelf = _shelf(owner_client)
    assert shelf["videos"] == [] and shelf["needs_google"] == "reconnect" and shelf["playlist"]["title"] is None
    mine.refresh_error = None
    connected(owner_client)
    assert len(_shelf(owner_client)["videos"]) == 2


def test_an_old_removal_is_not_put_back_on_a_private_shelf(owner_client, mine, hidden, google, session_factory, owner):
    connected(owner_client)
    _put_follow(owner_client)
    with session_factory() as s:
        s.add(PlaylistRemoval(
            profile_id=owner, playlist_id=PRIVATE, video_id=C, title="Old",
            created_at=datetime.now(timezone.utc) - timedelta(days=DROP_AFTER_DAYS + 1),
        ))
        s.commit()
        prune_removals(s)
        assert s.exec(select(PlaylistRemoval)).all() == []
    assert set(_items(session_factory)) == {A, B}


def test_disconnecting_during_a_read_keeps_nothing_of_it(owner_client, mine, hidden, google, session_factory, owner):
    connected(owner_client)
    _put_follow(owner_client)
    durations = mine.video_durations

    async def disconnected_meanwhile(token, ids):
        with session_factory() as s:
            forget_reads(s, owner)
            s.delete(google[1].account(s, owner))
            s.commit()
        return await durations(token, ids)

    mine.video_durations = disconnected_meanwhile
    _refresh(session_factory)
    assert _items(session_factory) == {}
    assert (_row(session_factory).title, _row(session_factory).last_error) == ("", "google")


def test_the_database_can_be_written_while_youtube_and_google_are_asked(mine, google, tmp_path, monkeypatch, owner_client):
    """Regression: a playlist turning private was switched, not committed, and then Google was awaited."""
    engine = create_engine(f"sqlite:///{tmp_path}/bsf.db", connect_args={"timeout": 0.1, "check_same_thread": False})
    SQLModel.metadata.create_all(engine)
    writes = []

    def another_write():
        with Session(engine) as other:
            other.add(ProfileSearch(profile_id=9, query=f"search {len(writes)}"))
            other.commit()  # "database is locked" if the reader holds the write lock
        writes.append(1)

    def watched(name):
        original = getattr(mine, name)

        async def call(*args):
            another_write()
            return await original(*args)

        monkeypatch.setattr(mine, name, call)

    for name in ("refresh", "list_my_playlists", "list_playlist_items", "video_durations"):
        watched(name)

    def refused(pid, limit):
        another_write()
        raise TubeUnavailableError("This playlist is private")

    monkeypatch.setattr(tube_service._source, "playlist", refused)
    with Session(engine) as s:
        token = google_crypto.encrypt(google_crypto.parse_key(KEY), 1, REFRESH)
        s.add(GoogleAccount(profile_id=1, channel_id="UCmine", channel_title="My channel", refresh_token_enc=token, scopes=""))
        s.add(Playlist(playlist_id=PRIVATE, title="Was public", last_checked_at=T))
        s.add(PlaylistFollow(profile_id=1, playlist_id=PRIVATE))
        s.add(PlaylistFollow(profile_id=2, playlist_id=PRIVATE))
        s.commit()
        asyncio.run(playlist_library.refresh_playlist(s, s.get(Playlist, PRIVATE)))  # made private: switches
        assert s.get(Playlist, PRIVATE).read_via == ReadVia.GOOGLE
        assert s.get(PlaylistFollow, (2, PRIVATE)) is None
        mine.playlists = [_own(SECOND)]
        mine.entries[SECOND] = mine.entries[PRIVATE]
        asyncio.run(playlist_library.follow(s, 1, SECOND))
        assert len(playlist_library.items(s, SECOND, 10)) == 2
    assert len(writes) >= 8


def test_a_changed_token_key_asks_to_reconnect_and_home_still_opens(owner_client, mine, hidden, google):
    connected(owner_client)
    _put_follow(owner_client)
    google[3].now += 7200
    google[1]._key = google_crypto.parse_key(google_crypto.new_key())
    r = owner_client.get("/api/google/playlists")
    assert r.status_code == 409 and r.json()["detail"]["reason"] == "reconnect"
    assert owner_client.get("/api/google/status").json()["needs_reconnect"] is True  # the card says so too
    assert owner_client.get("/api/tube/home").status_code == 200


def test_no_token_is_logged_while_reading(owner_client, mine, hidden, google, session_factory, caplog):
    caplog.set_level(logging.DEBUG)
    connected(owner_client)
    _put_follow(owner_client)
    google[3].now += 7200
    mine.read_error = GoogleUnavailableError("503")
    owner_client.get("/api/google/playlists")
    owner_client.get("/api/tube/home")
    _put_follow(owner_client, OTHERS)
    hidden.add(OTHERS)  # its reads fail: is it an own one, made private?
    _refresh(session_factory, OTHERS)
    logged = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    assert "own playlists of profile" in logged
    assert REFRESH not in logged and "access-" not in logged


def test_a_removed_profile_takes_its_old_watch_later_rows_along(owner_client, session_factory, owner):
    _, friend = add_friend(owner_client)
    with session_factory() as s:
        for profile in (owner, friend):
            s.add(ProfileLater(profile_id=profile, video_id=A, title="Saved"))
        s.commit()
    assert owner_client.delete(f"/api/profiles/{friend}").status_code == 204
    with session_factory() as s:
        assert [r.profile_id for r in s.exec(select(ProfileLater)).all()] == [owner]


# --- the adapter's mapping (no network) -------------------------------------------------------


@pytest.fixture
def api(monkeypatch):
    """HttpYouTubeAccount with canned answers; what it asked is kept."""
    account = HttpYouTubeAccount("id", "secret", "https://bsf.example.com/api/google/callback")
    asked, answers = [], []

    async def request(method, url, what, token=None, **kwargs):
        assert method == "GET" and token == "access" and "access" not in url
        asked.append((what, kwargs["params"]))
        return httpx.Response(200, json=answers.pop(0))

    monkeypatch.setattr(account, "_request", request)
    return account, asked, answers


def test_own_playlists_are_paged_and_mapped(api):
    account, asked, answers = api
    item = lambda pid, status: {
        "id": pid, "snippet": {"title": pid, "thumbnails": {"medium": {"url": "https://i.ytimg.com/m.jpg"}}},
        "status": {"privacyStatus": status}, "contentDetails": {"itemCount": 7},
    }
    answers += [{"items": [item("PL1", "public")], "nextPageToken": "p2"}, {"items": [item("PL2", "private"), item("PL3", "new-kind")]}]
    out = asyncio.run(account.list_my_playlists("access"))
    assert [(p.id, p.privacy.value) for p in out] == [("PL1", "public"), ("PL2", "private"), ("PL3", "private")]
    assert (out[0].item_count, out[0].thumbnail_url) == (7, "https://i.ytimg.com/m.jpg")
    assert asked[0][1]["mine"] == "true" and "pageToken" not in asked[0][1] and asked[1][1]["pageToken"] == "p2"


def test_private_and_deleted_videos_are_dropped_and_the_limit_ends_the_paging(api):
    account, asked, answers = api
    item = lambda vid, status: {
        "snippet": {"title": vid, "publishedAt": "2026-11-01T12:00:00Z", "videoOwnerChannelId": "UCa", "videoOwnerChannelTitle": "A"},
        "contentDetails": {"videoId": vid}, "status": {"privacyStatus": status},
    }
    page = {"items": [item(A, "public"), item(B, "private"), item(C, "privacyStatusUnspecified")], "nextPageToken": "more"}
    answers += [page, page, page]
    out = asyncio.run(account.list_playlist_items("access", "PLx", PAGE * 2))
    assert out == [OwnPlaylistItem(A, A, T, "UCa", "A")] * 2 and len(asked) == 2


def test_durations_are_asked_fifty_at_a_time(api):
    account, asked, answers = api
    answers += [{"items": [{"id": A, "contentDetails": {"duration": "PT1H2M3S"}}]},
                {"items": [{"id": B, "contentDetails": {"duration": "P0D"}}, {"id": C, "contentDetails": {"duration": "P1DT5S"}}]}]
    out = asyncio.run(account.video_durations("access", [f"video{i:06}" for i in range(PAGE + 1)]))
    assert out == {A: 3723, B: None, C: 86405}
    assert [len(params["id"].split(",")) for _, params in asked] == [50, 1]
