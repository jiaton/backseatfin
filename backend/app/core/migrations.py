"""One-off data copies, each run once at start and marked done in `DataMigration`.

A copy is a function in COPIES, under a name that never changes: `run` calls the ones
not marked done yet, each in its own transaction with its mark, and logs what it copied
("data migration <name>: copied {...}") for the deploy report. A copy must skip rows
already there, so an interrupted run can be repeated safely.

History: "profiles-1" (1.1.0) copied the pre-profile YouTube library into the owner's
profile; its source tables are dropped since (`db.REMOVED_TABLES`). Its DataMigration
row stays, as a record."""

import logging
from collections.abc import Callable
from datetime import datetime

from sqlalchemy import Engine
from sqlmodel import Field, Session, SQLModel

from app.auth.models import utcnow
from app.auth.profiles import ensure_owner

log = logging.getLogger(__name__)

# name → copy(session) → what it copied, e.g. {"rows": 12}. None at the moment.
Copy = Callable[[Session], dict[str, int]]
COPIES: dict[str, Copy] = {}


class DataMigration(SQLModel, table=True):
    name: str = Field(primary_key=True)
    done_at: datetime = Field(default_factory=utcnow)


def run(engine: Engine) -> None:
    with Session(engine) as session:
        ensure_owner(session)  # a new install's (or one whose row was deleted by hand)
        session.commit()
        for name, copy in COPIES.items():
            if session.get(DataMigration, name) is not None:
                continue
            counts = copy(session)
            session.add(DataMigration(name=name))
            session.commit()
            log.info("data migration %s: copied %s", name, counts)
