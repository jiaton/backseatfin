from datetime import timedelta

from fastapi.testclient import TestClient

from app.auth.invites import ALPHABET, MAX_FAILURES, normalize
from app.container import auth_service
from app.main import app
from tests.profile_helpers import KEY, add_friend, invite, join


def test_an_invite_signs_a_browser_in_to_the_friend_profile_once(owner_client):
    pid = owner_client.post("/api/profiles", json={"name": "Sam"}).json()["id"]
    r = owner_client.post(f"/api/profiles/{pid}/invites", headers={"Host": "car.example.com", "X-Forwarded-Proto": "https"})
    code = r.json()["code"]
    assert len(code) == 9 and code[4] == "-" and r.json()["url"] == f"https://car.example.com/join#{code}"
    listed = {p["name"]: p for p in owner_client.get("/api/profiles").json()}
    assert listed["Owner"]["is_owner"] and listed["Sam"]["invite_expires_at"] is not None

    phone = TestClient(app)
    session = join(phone, code.lower().replace("-", " ")).json()  # however it's typed
    assert session["profile_name"] == "Sam" and session["profile_id"] == pid and session["is_owner"] is False
    assert phone.get("/api/auth/session").json()["profile_name"] == "Sam"
    assert owner_client.get("/api/profiles").json()[1]["invite_expires_at"] is None  # used
    join(TestClient(app), code, 404)  # one use


def test_wrong_expired_or_replaced_codes_are_404_and_guessing_is_capped(owner_client, monkeypatch):
    pid = owner_client.post("/api/profiles", json={"name": "Sam"}).json()["id"]
    old = invite(owner_client, pid)
    new = invite(owner_client, pid)  # replaces the first
    browser = TestClient(app)
    join(browser, old, 404)
    join(browser, "", 422)
    for _ in range(MAX_FAILURES - 1):
        join(browser, "AAAA-AAAA", 404)
    join(browser, new, 429)  # locked for everyone, even with a right code
    clock = auth_service.invites._clock
    monkeypatch.setattr(auth_service.invites, "_clock", lambda: clock() + timedelta(minutes=11))
    join(browser, new, 200)
    later = invite(owner_client, pid)
    monkeypatch.setattr(auth_service.invites, "_clock", lambda: clock() + timedelta(days=8))
    join(TestClient(app), later, 404)  # expired


def test_codes_avoid_look_alike_letters():
    assert normalize("ab-cd ef9h") == "ABCDEF9H"
    assert len(ALPHABET) == 31 and not set("01OIL") & set(ALPHABET)


def test_redeeming_while_signed_in_switches_profile_and_signs_the_old_device_out(owner_client):
    phone, sam = add_friend(owner_client, "Sam")
    old_device = phone.get("/api/auth/session").json()["device_id"]
    kim = owner_client.post("/api/profiles", json={"name": "Kim"}).json()["id"]
    assert join(phone, invite(owner_client, kim)).json()["profile_id"] == kim
    devices = {d["id"]: d for d in owner_client.get("/api/auth/devices").json()}
    assert devices[old_device]["revoked_at"] is not None and devices[old_device]["profile_id"] == sam


def test_pairing_puts_the_car_in_the_approvers_profile_and_pairing_again_moves_it(owner_client):
    phone, sam = add_friend(owner_client)
    car = TestClient(app)

    def pair(approver: TestClient) -> None:
        started = car.post("/api/auth/pairings").json()
        assert approver.post("/api/auth/pairings/approve", json={"code": started["code"]}).status_code == 200
        assert car.get(f"/api/auth/pairings/{started['pairing_id']}").json() == {"status": "approved"}

    pair(phone)
    first = car.get("/api/auth/session").json()
    assert first["profile_id"] == sam
    pair(owner_client)
    assert car.get("/api/auth/session").json()["is_owner"] is True
    devices = {d["id"]: d for d in owner_client.get("/api/auth/devices").json()}
    assert devices[first["device_id"]]["revoked_at"] is not None


def test_a_friend_sees_and_revokes_only_their_own_devices(owner_client):
    owner_phone = TestClient(app)
    owner_phone.post("/api/auth/login", json={"key": "test-key", "name": "Owner phone"})
    owner_device = owner_phone.get("/api/auth/session").json()["device_id"]
    phone, sam = add_friend(owner_client)
    mine = phone.get("/api/auth/devices").json()
    assert [d["profile_id"] for d in mine] == [sam]
    assert phone.delete(f"/api/auth/devices/{owner_device}").status_code == 404
    assert owner_phone.get("/api/auth/session").json()["is_owner"] is True
    assert {d["profile_id"] for d in owner_client.get("/api/auth/devices").json()} >= {sam}
    assert phone.delete(f"/api/auth/devices/{mine[0]['id']}").status_code == 200
    assert phone.get("/api/tube/history").status_code == 401


def test_every_owner_only_route_is_404_for_a_friend_device(owner_client):
    phone, sam = add_friend(owner_client)
    calls = [
        ("GET", "/api/profiles", None), ("POST", "/api/profiles", {"name": "X"}),
        ("PATCH", f"/api/profiles/{sam}", {"name": "X"}), ("DELETE", f"/api/profiles/{sam}", None),
        ("POST", f"/api/profiles/{sam}/invites", None), ("DELETE", f"/api/profiles/{sam}/invites", None),
    ]
    from app.auth.profile_routes import router

    assert len(calls) == len(router.routes)  # a new owner-only route belongs in this list
    for method, url, body in calls:
        assert phone.request(method, url, json=body).status_code == 404, (method, url)
    assert TestClient(app).get("/api/profiles").status_code == 401  # signed out: as before
    assert owner_client.get("/api/profiles").status_code == 200


def test_rename_and_remove_a_profile(owner_client):
    phone, sam = add_friend(owner_client)
    phone.put("/api/tube/later/aqz-KE-bpKQ")
    assert owner_client.patch(f"/api/profiles/{sam}", json={"name": "Samantha"}).json()["name"] == "Samantha"
    owner = owner_client.get("/api/profiles").json()[0]
    assert owner_client.delete(f"/api/profiles/{owner['id']}").status_code == 409
    assert owner_client.delete(f"/api/profiles/{sam}").status_code == 204
    assert phone.get("/api/tube/history").status_code == 401  # its devices are gone
    assert owner_client.delete(f"/api/profiles/{sam}").status_code == 404
    assert [p["name"] for p in owner_client.get("/api/profiles").json()] == ["Owner"]


def test_friend_profiles_are_capped(owner_client, monkeypatch):
    import app.auth.profiles as profiles

    monkeypatch.setattr(profiles, "MAX_FRIENDS", 1)
    assert owner_client.post("/api/profiles", json={"name": "A"}).status_code == 201
    assert owner_client.post("/api/profiles", json={"name": "B"}).status_code == 409
    assert owner_client.post("/api/profiles", json={"name": " "}).status_code == 422


def test_the_api_key_and_a_setup_code_login_are_the_owner(owner_client):
    assert owner_client.get("/api/auth/session").json()["is_owner"] is True
    browser = TestClient(app)
    assert browser.post("/api/auth/login", json={"key": KEY["X-API-Key"]}).json()["is_owner"] is True
