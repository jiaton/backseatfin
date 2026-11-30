import asyncio
from contextlib import AsyncExitStack

import pytest

from app.auth.deps import claimant_for
from app.auth.service import Principal
from app.stream.ports import Claimant
from app.stream.slots import SlotPolicy, TooManyStreamsError

OWNER = Claimant("profile:1", priority=True)
KEY = Claimant("api_key", priority=True)
SAM = Claimant("profile:2", priority=False)
KIM = Claimant("profile:3", priority=False)
EMBY = Claimant("emby:u1", priority=False)


async def _take(policy: SlotPolicy, stack: AsyncExitStack, *claimants: Claimant) -> None:
    for c in claimants:
        await stack.enter_async_context(policy.slot(c))


async def _refused(policy: SlotPolicy, claimant: Claimant) -> bool:
    try:
        async with policy.slot(claimant):
            return False
    except TooManyStreamsError:
        return True


def test_friends_get_one_stream_each_and_leave_a_slot_for_the_owner():
    async def run():
        policy = SlotPolicy(3, wait_s=0)
        async with AsyncExitStack() as stack:
            await _take(policy, stack, SAM)
            assert await _refused(policy, SAM)  # one each
            await _take(policy, stack, KIM)
            assert await _refused(policy, EMBY)  # friends together: max - 1
            await _take(policy, stack, OWNER)  # the slot kept for the owner
            assert await _refused(policy, KEY)  # all taken: nobody is stopped for anyone

    asyncio.run(run())


def test_the_owner_may_use_every_slot():
    async def run():
        policy = SlotPolicy(2, wait_s=0)
        async with AsyncExitStack() as stack:
            await _take(policy, stack, OWNER, KEY)
            assert await _refused(policy, SAM) and await _refused(policy, OWNER)

    asyncio.run(run())


def test_a_freed_slot_counts_again_and_a_waiting_claimant_gets_it():
    async def run():
        policy = SlotPolicy(2, wait_s=2)
        first = policy.slot(SAM)
        await first.__aenter__()

        async def seek_again():
            async with policy.slot(SAM):  # a seek: the new socket arrives before the old one is gone
                return True

        waiting = asyncio.create_task(seek_again())
        await asyncio.sleep(0.3)
        assert not waiting.done()
        await first.__aexit__(None, None, None)
        assert await asyncio.wait_for(waiting, 1)

    asyncio.run(run())


def test_a_single_slot_server_keeps_it_for_the_owner():
    async def run():
        policy = SlotPolicy(1, wait_s=0)
        assert await _refused(policy, SAM)
        assert not await _refused(policy, OWNER)

    asyncio.run(run())


@pytest.mark.parametrize(("principal", "expected"), [
    (Principal(via="api_key", profile_id=1, is_owner=True), Claimant("api_key", True)),
    (Principal(via="device", device_id=5, profile_id=1, is_owner=True), Claimant("profile:1", True)),
    (Principal(via="device", device_id=6, profile_id=2), Claimant("profile:2", False)),
    (Principal(via="player", emby_token="t", emby_user_id="u1"), Claimant("emby:u1", False)),
])
def test_who_has_priority(principal, expected):
    assert claimant_for(principal) == expected


def test_listed_emby_users_count_as_the_owner(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "priority_emby_users", " owner-emby-id, other-id ,")
    assert claimant_for(Principal(via="player", emby_user_id="owner-emby-id")) == Claimant("emby:owner-emby-id", True)
    assert claimant_for(Principal(via="player", emby_user_id="friend-id")).priority is False
