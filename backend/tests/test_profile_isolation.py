"""What one profile does never shows in another's library, route by route."""

from sqlmodel import select

from app.container import recommender
from app.tube.models import ProfileSearch
from app.tube.ports import VideoCard
from tests.profile_helpers import add_friend
from tests.test_tube_service import VID

UC = "UCSMOQeBJ2RAnuFungnQOxLg"
PL = "PLa1F2ddGya_-UvuAqHAksYnB0qL9yWDO6"


def test_a_friends_library_is_their_own(owner_client, monkeypatch, session_factory, owner):
    phone, sam = add_friend(owner_client)
    asked = []

    async def per_profile(session, profile_id):
        asked.append(profile_id)
        return [VideoCard("rrrrrrrrrrr", f"for {profile_id}")]

    monkeypatch.setattr(recommender, "recommendations", per_profile)

    # The friend does everything there is to do.
    assert phone.post(f"/api/tube/videos/{VID}/progress", json={"position_seconds": 100}).status_code == 204
    assert phone.put(f"/api/tube/later/{VID}").status_code == 204
    assert phone.put(f"/api/tube/channels/{UC}/follow").status_code == 200
    assert phone.put(f"/api/tube/playlists/{PL}/follow").status_code == 200
    assert phone.get("/api/tube/search", params={"q": "open movie"}).status_code == 200

    # The friend sees it all…
    home = phone.get("/api/tube/home").json()
    assert [v["id"] for v in home["continue_watching"]] == [VID]
    assert [v["id"] for v in home["later"]] == [VID] and len(home["playlists"]) == 1
    assert [v["id"] for v in home["feed"]] == [VID]
    video = phone.get(f"/api/tube/videos/{VID}").json()
    assert video["later"] and video["following"] and video["video"]["position_seconds"] == 100
    assert phone.get(f"/api/tube/channels/{UC}").json()["following"] is True
    assert phone.get(f"/api/tube/playlists/{PL}").json()["following"] is True
    assert len(phone.get("/api/tube/history").json()) == 1
    following = phone.get("/api/tube/following").json()
    assert len(following["channels"]) == 1 and len(following["playlists"]) == 1
    assert phone.get("/api/tube/next", params={"list": f"shelf:{PL}", "after": "bbbbbbbbbbb"}).json()["id"] == "aaaaaaaaaaa"

    # …and the owner none of it.
    home = owner_client.get("/api/tube/home").json()
    assert home["continue_watching"] == home["later"] == home["playlists"] == home["feed"] == []
    video = owner_client.get(f"/api/tube/videos/{VID}").json()
    assert not video["later"] and not video["following"] and video["video"]["position_seconds"] is None
    assert owner_client.get(f"/api/tube/channels/{UC}").json()["following"] is False
    assert owner_client.get(f"/api/tube/playlists/{PL}").json()["following"] is False
    assert owner_client.get("/api/tube/history").json() == []
    assert owner_client.get("/api/tube/following").json() == {"channels": [], "playlists": []}
    assert owner_client.get("/api/tube/next", params={"list": f"shelf:{PL}", "after": "bbbbbbbbbbb"}).json() is None
    assert owner_client.get("/api/tube/next", params={"list": "later", "after": VID}).json() is None
    assert owner_client.delete(f"/api/tube/channels/{UC}/follow").status_code == 404
    assert owner_client.delete(f"/api/tube/playlists/{PL}/follow").status_code == 404
    assert set(asked) == {sam, owner}  # recommendations per profile

    # The owner's changes leave the friend's alone.
    owner_client.post(f"/api/tube/history/{VID}/hide")
    owner_client.delete(f"/api/tube/history/{VID}")
    owner_client.delete(f"/api/tube/later/{VID}")
    assert len(phone.get("/api/tube/history").json()) == 1
    assert [v["id"] for v in phone.get("/api/tube/home").json()["continue_watching"]] == [VID]
    assert [v["id"] for v in phone.get("/api/tube/home").json()["later"]] == [VID]

    # Searches are kept per profile (a recommendation input).
    with session_factory() as s:
        assert [(r.profile_id, r.query) for r in s.exec(select(ProfileSearch)).all()] == [(sam, "open movie")]


def test_a_follow_shared_with_another_profile_keeps_the_feed(owner_client):
    phone, _ = add_friend(owner_client)
    phone.put(f"/api/tube/channels/{UC}/follow")
    owner_client.put(f"/api/tube/channels/{UC}/follow")
    assert phone.delete(f"/api/tube/channels/{UC}/follow").status_code == 204
    assert [v["id"] for v in owner_client.get("/api/tube/home").json()["feed"]] == [VID]
    assert phone.get("/api/tube/home").json()["feed"] == []


def test_recommendations_are_cached_and_invalidated_per_profile():
    recommender._cached.clear()
    recommender._cached[1] = ([VideoCard("a" * 11, "a")], 1e18)
    recommender._cached[2] = ([VideoCard("b" * 11, "b")], 1e18)
    recommender.invalidate(2)
    assert recommender._cached[1][1] == 1e18 and recommender._cached[2][1] == float("-inf")
    recommender.forget(2)
    assert 2 not in recommender._cached
    recommender._cached.clear()
