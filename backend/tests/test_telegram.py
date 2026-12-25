"""Links sent to the server's Telegram bot, against a fake Telegram. No token here is real."""

import asyncio
import json
import logging
import re
import string
from datetime import timedelta
from types import SimpleNamespace

import httpx
import pytest
from sqlmodel import select

import app.container as container
import app.telegram.routes as telegram_routes
import app.telegram.service as service_module
from app.auth.models import Profile
from app.core.config import Settings
from app.inbox.links import Links
from app.inbox.models import ProfileInbox
from app.inbox.ports import LinkCard, NotAVideoError
from app.inbox.service import INBOX_SIZE, Inbox
from app.telegram.adapter import HttpTelegram
from app.telegram.codes import CODE_TTL_S, LinkCodes
from app.telegram.limits import PER_MINUTE, ChatLimit
from app.telegram.models import TelegramLink
from app.telegram.ports import Message, TelegramError, Update
from app.telegram.service import TelegramBot
from app.telegram.texts import KEYS, TEXTS, say
from app.telegram.worker import MAX_WAIT_S, TelegramLoop
from app.tube.ports import TubeBlockedError, TubeUnavailableError
from tests.example_extension import ExampleLinks
from tests.profile_helpers import add_friend

SECRET = "AAEexample-made_up_secret0123456789"
TOKEN = f"123456789:{SECRET}"
CHAT, OTHER_CHAT = 9_000_000_001, 9_000_000_002
VIDEO = "https://youtu.be/aaaaaaaaaaa"


class FakeTelegram:
    def __init__(self):
        self.sent: list[tuple[int, str]] = []
        self.name: str | None = "example_bot"

    async def username(self):
        if self.name is None:
            raise TelegramError("getMe: ConnectError")
        return self.name

    async def updates(self, offset):
        raise AssertionError("the loop's alone")

    async def send(self, chat_id, text):
        self.sent.append((chat_id, text))


class FakeYouTube:
    async def resolve(self, url):
        for word, error in [
            ("playlist", NotAVideoError("playlist")), ("blocked", TubeBlockedError("not a bot?")),
            ("private", TubeUnavailableError("Private video")), ("broken", RuntimeError("no such thing")),
        ]:
            if word in url:
                raise error
        video_id = url.removeprefix("https://youtu.be/")
        return LinkCard(source="youtube", id=video_id, title=f"Video {video_id}") if video_id != url else None


@pytest.fixture
def bot(owner_client, session_factory, monkeypatch):
    """The app with a bot: `.say(text)` is a message to it, answered by what it says back."""
    now = SimpleNamespace(at=1000.0)
    port, links = FakeTelegram(), Links(FakeYouTube())
    links.add("example", ExampleLinks())
    made = TelegramBot(
        port, links, Inbox(), session_factory, container._profile_name, LinkCodes(lambda: now.at), ChatLimit(lambda: now.at),
    )
    monkeypatch.setattr(telegram_routes, "telegram_bot", made)
    monkeypatch.setattr(container, "telegram_bot", made)

    def tell(text, chat=CHAT, language=None):
        port.sent.clear()
        asyncio.run(made.handle([Update(1, Message(chat, chat, text, language))]))
        assert {c for c, _ in port.sent} <= {chat}
        return port.sent[0][1] if port.sent else None

    def code(client=owner_client):
        r = client.post("/api/telegram/connect")
        assert r.status_code == 200
        return r.json()["url"].removeprefix("https://t.me/example_bot?start=")

    return SimpleNamespace(bot=made, port=port, now=now, say=tell, code=code, client=owner_client)


def _inbox(client) -> list[str]:
    return [i["video"]["id"] for i in client.get("/api/inbox").json()["items"]]


def _status(client) -> bool:
    return client.get("/api/telegram/status").json()["connected"]


# --- connecting ------------------------------------------------------------------------


def test_a_code_connects_the_chat_to_its_profile_once(bot, session_factory, owner):
    assert bot.client.get("/api/telegram/status").json() == {"available": True, "connected": False, "linked_at": None}
    r = bot.client.post("/api/telegram/connect").json()
    assert r["expires_in"] == 600
    code = r["url"].removeprefix("https://t.me/example_bot?start=")
    assert re.fullmatch(r"[A-Za-z0-9_-]{22}", code)  # 128 bits, in what a t.me link may carry (64 at most)
    assert bot.say(f"/start {code}") == say("en", "linked", name="Owner")
    assert _status(bot.client)
    assert bot.client.get("/api/telegram/status").json()["linked_at"].endswith("Z")
    with session_factory() as s:
        [row] = s.exec(select(TelegramLink)).all()
        assert (row.profile_id, row.chat_id, row.user_id) == (owner, CHAT, CHAT)
    # Used: another chat gets nothing for it.
    assert bot.say(f"/start {code}", OTHER_CHAT) == say("en", "bad_code")
    assert bot.say(VIDEO, OTHER_CHAT) == say("en", "not_linked")


@pytest.mark.parametrize("text", ["/start {}x", "/start é", "/start"])
def test_a_wrong_code_connects_nothing_and_leaves_the_right_one(bot, text):
    code = bot.code()
    assert bot.say(text.format(code)) == say("en", "not_linked" if text == "/start" else "bad_code")
    assert not _status(bot.client)
    assert bot.say(f"/start@example_bot {code}") == say("en", "linked", name="Owner")


def test_a_code_expires_and_a_new_one_replaces_it(bot):
    old = bot.code()
    bot.now.at += CODE_TTL_S
    assert bot.say(f"/start {old}") == say("en", "bad_code")
    first, second = bot.code(), bot.code()
    bot.now.at += CODE_TTL_S - 1
    assert bot.say(f"/start {first}") == say("en", "bad_code")
    assert bot.say(f"/start {second}") == say("en", "linked", name="Owner")


def test_a_used_code_coming_again_from_its_chat_is_still_connected(bot, session_factory):
    code = bot.code()
    connected = say("en", "linked", name="Owner")
    assert bot.say(f"/start {code}") == bot.say(f"/start {code}") == connected
    bot.bot._codes = LinkCodes()  # the server started again: the codes are forgotten
    assert bot.say(f"/start {code}") == connected
    assert bot.say(f"/start {code}", OTHER_CHAT) == say("en", "bad_code")  # another chat's isn't
    with session_factory() as s:  # connected long ago: this is some other, old link
        row = s.exec(select(TelegramLink)).one()
        row.linked_at -= timedelta(seconds=CODE_TTL_S)
        s.add(row)
        s.commit()
    assert bot.say(f"/start {code}") == say("en", "bad_code")
    assert _status(bot.client)
    bot.say(f"/start {bot.code()}")
    bot.say("/stop")
    assert bot.say(f"/start {code}") == say("en", "bad_code")  # disconnected since


def test_each_profile_has_its_own_chat(bot):
    phone, sam = add_friend(bot.client)
    bot.say(f"/start {bot.code(phone)}", OTHER_CHAT)
    assert _status(phone) and not _status(bot.client)
    bot.say(f"/start {bot.code()}")
    bot.say(VIDEO, OTHER_CHAT)
    assert (_inbox(phone), _inbox(bot.client)) == (["aaaaaaaaaaa"], [])
    # The owner sees who is connected; to a friend that address isn't there.
    accounts = bot.client.get("/api/telegram/accounts").json()
    assert {a["profile_id"] for a in accounts} == {sam, bot.client.get("/api/auth/session").json()["profile_id"]}
    assert all(set(a) == {"profile_id", "linked_at"} for a in accounts)  # not their chat's id
    assert phone.get("/api/telegram/accounts").status_code == 404
    # The friend's chat moves to the owner's profile: a chat has one, and a profile has one.
    assert bot.say(f"/start {bot.code()}", OTHER_CHAT) == say("en", "linked", name="Owner")
    assert _status(bot.client) and not _status(phone)
    assert bot.say(VIDEO) == say("en", "not_linked")
    # A friend disconnecting leaves the owner's.
    assert phone.post("/api/telegram/disconnect").status_code == 204
    assert _status(bot.client)


def test_disconnecting_from_the_chat_or_from_settings(bot):
    bot.say(f"/start {bot.code()}")
    assert bot.say("/stop") == say("en", "unlinked")
    assert not _status(bot.client)
    assert bot.say(VIDEO) == say("en", "not_linked")
    bot.say(f"/start {bot.code()}")
    unused = bot.code()
    assert bot.client.post("/api/telegram/disconnect").status_code == 204
    assert not _status(bot.client)
    assert bot.say(f"/start {unused}") == say("en", "bad_code")  # its open code went too
    assert _inbox(bot.client) == []


def test_the_owner_disconnects_a_profiles_chat_and_a_friend_cant(bot):
    phone, sam = add_friend(bot.client)
    mine = bot.client.get("/api/auth/session").json()["profile_id"]
    bot.say(f"/start {bot.code()}")
    bot.say(f"/start {bot.code(phone)}", OTHER_CHAT)
    unused = bot.code(phone)
    for profile_id in (mine, sam):  # not even their own this way: it's the owner's address
        assert phone.delete(f"/api/profiles/{profile_id}/telegram").status_code == 404
    assert _status(phone) and _status(bot.client)
    assert bot.client.delete(f"/api/profiles/{sam}/telegram").status_code == 204
    assert not _status(phone) and _status(bot.client)
    assert bot.say(VIDEO, OTHER_CHAT) == say("en", "not_linked")
    assert bot.say(f"/start {unused}", OTHER_CHAT) == say("en", "bad_code")
    assert bot.client.delete("/api/profiles/999/telegram").status_code == 404


@pytest.mark.parametrize("still_a_bot", [True, False])
def test_a_removed_profile_takes_its_chat_along(bot, session_factory, monkeypatch, still_a_bot):
    phone, sam = add_friend(bot.client)
    bot.say(f"/start {bot.code(phone)}")
    unused = bot.code(phone)
    if not still_a_bot:  # the token was taken out since
        monkeypatch.setattr(container, "telegram_bot", None)
    assert bot.client.delete(f"/api/profiles/{sam}").status_code == 204
    with session_factory() as s:
        assert s.exec(select(TelegramLink)).all() == []
    assert bot.say(f"/start {unused}") == say("en", "bad_code")


def test_a_link_still_being_looked_up_is_dropped_when_its_profile_goes(bot, session_factory):
    phone, sam = add_friend(bot.client)
    bot.say(f"/start {bot.code(phone)}")

    class Slow:
        async def resolve(self, url):
            await asyncio.to_thread(bot.client.delete, f"/api/profiles/{sam}")
            return LinkCard(source="youtube", id="aaaaaaaaaaa", title="Late")

    bot.bot._links = Links(Slow())
    assert bot.say(VIDEO) == say("en", "not_linked")
    with session_factory() as s:
        assert s.get(Profile, sam) is None and s.exec(select(ProfileInbox)).all() == []


def test_telegram_not_answering_is_503(bot):
    bot.port.name = None
    assert bot.client.post("/api/telegram/connect").status_code == 503


def test_without_the_setting_there_is_nothing(owner_client):
    assert container.telegram_bot is None and container.telegram_loop is None
    assert owner_client.get("/api/telegram/status").json() == {"available": False, "connected": False, "linked_at": None}
    for method, path in [("POST", "telegram/connect"), ("POST", "telegram/disconnect"), ("GET", "telegram/accounts"), ("DELETE", "profiles/1/telegram")]:
        r = owner_client.request(method, f"/api/{path}")
        assert (r.status_code, r.json()["detail"]) == (404, "Telegram isn't set up on this server")


def test_the_setting_turns_it_on_and_a_wrong_one_doesnt(monkeypatch, caplog):
    monkeypatch.setattr(container, "settings", Settings(telegram_bot_token=f" {TOKEN} "))
    bot, loop = container._telegram()
    assert isinstance(bot, TelegramBot) and isinstance(loop, TelegramLoop)
    monkeypatch.setattr(container, "settings", Settings(telegram_bot_token=f"{TOKEN}/x"))
    assert container._telegram() == (None, None)
    assert "TELEGRAM_BOT_TOKEN isn't a bot token" in caplog.text and SECRET not in caplog.text


# --- messages --------------------------------------------------------------------------


@pytest.fixture
def linked(bot):
    bot.say(f"/start {bot.code()}")
    bot.now.at += 60
    return bot


def test_a_link_goes_to_the_car(linked):
    assert linked.say(f"Look at this\n{VIDEO}?") == "Sent to the car: Video aaaaaaaaaaa"
    assert linked.say("https://videos.example.com/watch/a1").startswith("Sent to the car: ")  # an extension's
    [newest, first] = linked.client.get("/api/inbox").json()["items"]
    assert (newest["video"]["source"], first["video"]["id"], first["dismissed"]) == ("example", "aaaaaaaaaaa", False)


def test_the_car_gets_the_same_ten_newest(linked):
    letters = string.ascii_lowercase[: INBOX_SIZE + 2]
    for c in letters:
        linked.now.at += 60
        linked.say(f"https://youtu.be/{c * 11}")
    assert _inbox(linked.client) == [c * 11 for c in reversed(letters)][:INBOX_SIZE]


@pytest.mark.parametrize(("text", "answer"), [
    ("https://youtube.com/playlist?list=PL1", say("en", "not_video")),
    ("https://nothing.example.org/x", say("en", "no_link")),
    ("https://youtu.be/blocked", say("en", "blocked")),
    ("https://youtu.be/private", say("en", "failed", message="Private video")),
    ("https://youtu.be/broken", say("en", "look_up_failed")),
    ("https://videos.example.com/members/1", "This can't be sent to the car: That video is for members of example.com."),  # an extension's own
])
def test_why_a_link_wasnt_sent(linked, caplog, text, answer):
    assert linked.say(text) == answer
    assert _inbox(linked.client) == []
    assert "no such thing" not in caplog.text


@pytest.mark.parametrize(("language", "answer"), [
    ("zh-hans", "无法发送到车上：这个视频仅限 example.com 会员观看。"),
    ("de", say("de", "refused", message="That video is for members of example.com.")),  # no German words
])
def test_an_extensions_refusal_in_the_senders_language(linked, language, answer):
    update = Update(1, Message(CHAT, CHAT, "https://videos.example.com/members/1", language=language))
    asyncio.run(linked.bot.handle([update]))
    assert linked.port.sent[-1][1] == answer


def test_a_link_that_hangs_ends_only_the_waiting(linked, monkeypatch):
    monkeypatch.setattr(service_module, "LOOK_UP_S", 0.02)
    done = []

    class Slow:
        async def resolve(self, url):
            await asyncio.sleep(0.06)
            done.append(url)

    linked.bot._links = Links(Slow())

    async def main():
        await linked.bot.handle([Update(1, Message(CHAT, CHAT, VIDEO))])
        assert linked.port.sent[-1][1] == say("en", "look_up_failed") and not done
        await asyncio.sleep(0.08)

    asyncio.run(main())
    assert done == [VIDEO]  # a viewer may be waiting for the same load


@pytest.mark.parametrize("text", ["hello", "", "information", "/help", "/start", f"/what {VIDEO}"])
def test_anything_else_gets_one_line_of_help(linked, text):
    # "information" has the shape of a YouTube id: nothing is looked up without a link.
    linked.bot._links = None
    assert linked.say(text) == say("en", "help")


def test_ten_messages_a_minute_per_chat(linked):
    for _ in range(PER_MINUTE):
        assert linked.say("hello") == say("en", "help")
    assert linked.say(VIDEO) == say("en", "too_many")
    assert linked.say(VIDEO) is None  # said once
    assert _inbox(linked.client) == []
    assert linked.say("hello", OTHER_CHAT) == say("en", "not_linked")  # another chat has its own
    linked.now.at += 60
    assert linked.say(VIDEO).startswith("Sent")


def test_one_chats_failure_leaves_the_others_and_order_is_kept(linked, caplog):
    class Refusing(FakeTelegram):
        async def send(self, chat_id, text):
            if chat_id == OTHER_CHAT:
                raise TelegramError("sendMessage: HTTP 403", 403)
            await super().send(chat_id, text)

    linked.bot._port = port = Refusing()
    asyncio.run(linked.bot.handle([
        Update(1, Message(CHAT, CHAT, "https://youtu.be/bbbbbbbbbbb")), Update(2, Message(OTHER_CHAT, OTHER_CHAT, "hi")),
        Update(3), Update(4, Message(CHAT, CHAT, "https://youtu.be/ccccccccccc")),
    ]))
    assert [t for _, t in port.sent] == ["Sent to the car: Video bbbbbbbbbbb", "Sent to the car: Video ccccccccccc"]
    assert "a reply wasn't sent: sendMessage: HTTP 403" in caplog.text and str(OTHER_CHAT) not in caplog.text


def test_it_answers_in_the_senders_language(linked):
    assert linked.say(VIDEO, language="zh-hans") == "已发送到车上：Video aaaaaaaaaaa"
    assert linked.say(VIDEO, language="fr") == "Sent to the car: Video aaaaaaaaaaa"
    names = lambda s: sorted(n for _, n, _, _ in string.Formatter().parse(s) if n)  # noqa: E731
    for table in TEXTS.values():
        assert set(table) == set(KEYS)
        assert all(names(table[k]) == names(TEXTS["en"][k]) and table[k] for k in KEYS)


# --- the loop --------------------------------------------------------------------------


def _run_loop(*answers, took=50.0):
    """The loop over these answers (lists of updates or errors), until they're used up."""
    asked, slept, handled = [], [], []
    left, now, done = list(answers), SimpleNamespace(at=0.0), asyncio.Event()

    class Port(FakeTelegram):
        async def updates(self, offset):
            asked.append(offset)
            if not left:
                done.set()
                await asyncio.Event().wait()
            now.at += took
            answer = left.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer

    class Bot:
        async def handle(self, updates):
            handled.extend(u.id for u in updates)

    async def sleep(seconds):
        slept.append(seconds)

    async def main():
        loop = TelegramLoop(Port(), Bot(), sleep, lambda: now.at)
        loop.start()
        await asyncio.wait_for(done.wait(), 5)
        await asyncio.wait_for(loop.stop(), 5)  # in the middle of a long poll
        assert loop._task.cancelled()

    asyncio.run(main())
    return asked, slept, handled


def test_the_loop_asks_from_after_the_last_one():
    asked, slept, handled = _run_loop([], [Update(7), Update(8)], [], [Update(12)])
    assert asked == [None, None, 9, 9, 13] and handled == [7, 8, 12] and slept == []


class QueueTelegram(FakeTelegram):
    """Keeps updates like Telegram: until it's asked for later ones."""

    def __init__(self, *texts):
        super().__init__()
        self.queue = [Update(i, Message(CHAT, CHAT, t)) for i, t in enumerate(texts, 1)]

    async def updates(self, offset):
        self.queue = [u for u in self.queue if offset is None or u.id >= offset]
        while not self.queue:
            await asyncio.sleep(0.01)
        return list(self.queue)


async def _until(true):
    async with asyncio.timeout(5):
        while not true():
            await asyncio.sleep(0.01)


def test_a_stop_while_handling_has_it_delivered_again(linked):
    port = linked.bot._port = QueueTelegram(VIDEO, "https://youtu.be/bbbbbbbbbbb")
    working, looking = linked.bot._links, []

    class Hangs:
        async def resolve(self, text):
            looking.append(text)
            await asyncio.Event().wait()

    async def main():
        linked.bot._links = Hangs()
        loop = TelegramLoop(port, linked.bot)
        loop.start()
        await _until(lambda: looking)
        await asyncio.wait_for(loop.stop(), 5)
        assert loop._task.cancelled() and port.sent == [] and len(port.queue) == 2
        linked.bot._links = working  # the server is back
        loop = TelegramLoop(port, linked.bot)
        loop.start()
        await _until(lambda: not port.queue)
        await loop.stop()

    asyncio.run(main())
    assert [t for _, t in port.sent] == ["Sent to the car: Video aaaaaaaaaaa", "Sent to the car: Video bbbbbbbbbbb"]
    assert _inbox(linked.client) == ["bbbbbbbbbbb", "aaaaaaaaaaa"]


def test_a_bad_message_is_logged_by_type_and_skipped(linked, monkeypatch, caplog):
    port = linked.bot._port = QueueTelegram("https://youtu.be/bad", VIDEO)
    send = linked.bot._send

    async def breaks(m, profile_id):
        if "bad" in m.text:
            raise RuntimeError("secret words of the message")
        return await send(m, profile_id)

    monkeypatch.setattr(linked.bot, "_send", breaks)

    async def main():
        loop = TelegramLoop(port, linked.bot)
        loop.start()
        await _until(lambda: not port.queue)  # neither is asked for again
        await loop.stop()

    asyncio.run(main())
    assert [t for _, t in port.sent] == ["Sent to the car: Video aaaaaaaaaaa"]
    assert "a message wasn't handled: RuntimeError at " in caplog.text and "secret words" not in caplog.text


def test_messages_that_fail_together_dont_end_the_loop(caplog):
    class Breaks(FakeTelegram):
        async def handle(self, updates):
            raise RuntimeError("secret words")

    port = QueueTelegram("hi")

    async def main():
        loop = TelegramLoop(port, Breaks())
        loop.start()
        await _until(lambda: not port.queue)
        await loop.stop()

    asyncio.run(main())
    assert "messages skipped: RuntimeError at " in caplog.text and "secret words" not in caplog.text


def test_a_stopped_lookup_is_an_answer_not_the_end_of_the_loop(linked):
    class Stopped:
        async def resolve(self, text):
            raise asyncio.CancelledError  # what a shared load says when its first waiter was stopped

    linked.bot._links = Stopped()
    assert linked.say(VIDEO) == say("en", "look_up_failed")


def test_the_loop_doesnt_spin_on_empty_answers():
    assert _run_loop([], [], took=0.01)[1] == [1, 1]


def test_the_loop_waits_longer_after_each_failure(caplog):
    caplog.set_level(logging.INFO)
    down = [TelegramError("getUpdates: ConnectError") for _ in range(10)]
    asked, slept, handled = _run_loop([Update(3)], *down, [Update(4)], TelegramError("getUpdates: HTTP 429", 429, 40), [])
    assert slept == [2, 4, 8, 16, 32, 64, 128, 256, MAX_WAIT_S, MAX_WAIT_S, 40]  # then from the start, or as told
    assert handled == [3, 4] and set(asked[1:12]) == {4}  # nothing is skipped
    assert caplog.text.count("trying again") == 2 and caplog.text.count("working again") == 2


@pytest.mark.parametrize(("status", "hint"), [(401, "is TELEGRAM_BOT_TOKEN right?"), (409, "another program reads this bot's messages")])
def test_the_loop_says_what_to_look_at(caplog, status, hint):
    _run_loop(TelegramError(f"getUpdates: HTTP {status}", status))
    assert hint in caplog.text


# --- Telegram's API --------------------------------------------------------------------


def _telegram(answer):
    asked = []

    def handler(request):
        asked.append((str(request.url), json.loads(request.content)))
        if isinstance(answer, Exception):
            raise answer
        return answer if isinstance(answer, httpx.Response) else httpx.Response(200, json={"ok": True, "result": answer})

    return HttpTelegram(TOKEN, httpx.MockTransport(handler)), asked


def _raw(update_id=1, chat="private", **message):
    return {"update_id": update_id, "message": {
        "message_id": 5, "chat": {"id": CHAT, "type": chat}, "from": {"id": 42, "is_bot": False, "language_code": "de"}, **message,
    }}


def test_messages_are_read_from_private_chats_only(caplog):
    hidden = [{"type": "bold", "offset": 0, "length": 4}, {"type": "text_link", "offset": 0, "length": 4, "url": VIDEO}]
    telegram, asked = _telegram([
        _raw(1, text="hi"), _raw(2, caption="look", caption_entities=hidden, photo=[]), _raw(3, sticker={}),
        _raw(4, "group", text=VIDEO), _raw(5, "supergroup", text=VIDEO), _raw(6, "channel", text=VIDEO),
        {"update_id": 7, "channel_post": {"text": VIDEO}}, {"update_id": 8, "message": {"text": "no chat"}}, {"update_id": 9, "message": 3},
    ])
    updates = asyncio.run(telegram.updates(None))
    assert [u.id for u in updates] == list(range(1, 10))  # the ones passed over are received too
    assert [u.message.text for u in updates[:3]] == ["hi", f"look\n{VIDEO}", ""]
    assert updates[0].message == Message(CHAT, 42, "hi", "de")
    assert all(u.message is None for u in updates[3:])
    assert [r.getMessage() for r in caplog.records] == [f"telegram: an update was skipped: {e}" for e in ("KeyError", "TypeError")]
    asyncio.run(telegram.updates(10))
    assert [p for _, p in asked] == [
        {"timeout": 50, "allowed_updates": ["message"]}, {"timeout": 50, "allowed_updates": ["message"], "offset": 10},
    ]


def test_replies_are_plain_text():
    telegram, asked = _telegram({})
    asyncio.run(telegram.send(CHAT, "Sent: <b>*x*" + "y" * 5000))
    [(url, sent)] = asked
    assert url == f"https://api.telegram.org/bot{TOKEN}/sendMessage"
    assert sent["text"].startswith("Sent: <b>*x*") and len(sent["text"]) == 4096
    assert "parse_mode" not in sent and sent["link_preview_options"] == {"is_disabled": True}


@pytest.mark.parametrize(("answer", "status", "after"), [
    (httpx.ConnectError(f"no route to https://api.telegram.org/bot{TOKEN}/getUpdates"), None, None),
    (httpx.Response(502, text=f"<html>/bot{TOKEN}/getUpdates</html>"), None, None),
    (httpx.Response(401, json={"ok": False, "error_code": 401, "description": "Unauthorized"}), 401, None),
    (httpx.Response(429, json={"ok": False, "description": "Too Many Requests", "parameters": {"retry_after": 7}}), 429, 7),
])
def test_the_token_never_leaves_the_adapter(caplog, answer, status, after):
    caplog.set_level(logging.DEBUG)
    telegram, _ = _telegram(answer)
    with pytest.raises(TelegramError) as raised:
        asyncio.run(telegram.updates(None))
    e = raised.value
    assert (e.status, e.retry_after) == (status, after)
    assert e.__cause__ is None and e.__context__ is None  # nor in what a traceback would add
    assert SECRET not in f"{e!r}{e}{telegram!r}"

    async def main():  # the loop and the bot, with the real adapter, all the way to the log
        slept = asyncio.Event()

        async def sleep(_):
            slept.set()
            await asyncio.Event().wait()

        bot = TelegramBot(telegram, None, None, None, None)
        loop = TelegramLoop(telegram, bot, sleep)
        loop.start()
        await asyncio.wait_for(slept.wait(), 5)
        await loop.stop()
        await bot._chat([Message(CHAT, CHAT, VIDEO)])
        for _ in range(PER_MINUTE + 1):
            await bot._chat([Message(CHAT, CHAT, VIDEO)])

    asyncio.run(main())
    assert "telegram: no messages for now" in caplog.text and "a reply wasn't sent" in caplog.text
    assert SECRET not in caplog.text and TOKEN not in caplog.text


def test_httpx_doesnt_log_the_address(caplog):
    """At INFO it would, on every request (main.py sets its level)."""
    import app.main  # noqa: F401

    caplog.set_level(logging.DEBUG)
    telegram, asked = _telegram([])
    asyncio.run(telegram.updates(None))
    assert len(asked) == 1 and SECRET not in caplog.text
