import asyncio
import os
import tempfile

# Settings are read at import time; force a throwaway DB and a known key before any app
# module loads — overriding, not defaulting, since in CI the container's env_file carries
# the real values. Each test still gets its own in-memory engine via the fixture below.
os.environ["API_KEY"] = "test-key"
os.environ["DATABASE_PATH"] = os.path.join(tempfile.mkdtemp(), "import.db")
os.environ["EMBY_API_KEY"] = ""
os.environ["TELEGRAM_BOT_TOKEN"] = ""

import pytest  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402
from sqlmodel import Session, SQLModel, create_engine  # noqa: E402

import app.auth.models  # noqa: E402,F401
import app.core.migrations  # noqa: E402,F401
import app.inbox.models  # noqa: E402,F401
import app.telegram.models  # noqa: E402,F401
import app.tube.models  # noqa: E402,F401


@pytest.fixture(autouse=True)
def _own_warm_up_lock(monkeypatch):
    """The app's transcoder is shared by all tests, but a lock belongs to the first event loop
    in which one waits for another, and each start of the app in a test has its own."""
    from app.container import transcoder

    monkeypatch.setattr(transcoder, "_warming", asyncio.Lock())


@pytest.fixture
def engine():
    eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    SQLModel.metadata.create_all(eng)
    return eng


@pytest.fixture
def session_factory(engine):
    return lambda: Session(engine)


@pytest.fixture
def owner(session_factory) -> int:
    """The owner's profile id (init_db makes it; a bare test schema needs it made)."""
    from app.auth.profiles import owner_id

    with session_factory() as s:
        return owner_id(s)


from tests.google_helpers import google  # noqa: E402,F401 (a fixture: a fake Google behind the app)
from tests.profile_helpers import owner_client  # noqa: E402,F401 (a fixture: an API-key client, fake YouTube)
