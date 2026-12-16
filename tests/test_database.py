"""Tests for database declarations and schema initialization."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import inspect, select

from src.storage import (
    Database,
    Source,
    Event,
    Claim,
    Review,
    VerificationStatus,
    ReviewStatus,
    SourceType,
)
from src.storage.models import Base


def _source():
    return Source(
        id="test-source-1",
        name="Test RSS Feed",
        type=SourceType.RSS,
        url="https://example.com/feed.xml",
    )


def _event(event_id="test-event-1"):
    return Event(
        id=event_id,
        timestamp=datetime.now(UTC),
        title="Test Event",
        summary="Test event summary",
        verification_status=VerificationStatus.PROBABLE,
    )


def _claim():
    return [
        _event(),
        Claim(
            id="test-claim-1",
            event_id="test-event-1",
            claim_text="Test claim text",
            verification_status=VerificationStatus.ALLEGED,
        ),
    ]


def _review():
    return [
        _event(),
        Review(
            id="test-review-1",
            event_id="test-event-1",
            status=ReviewStatus.PENDING,
        ),
    ]


def test_init_db_creates_declared_schema(tmp_path):
    """init_db creates the tables declared by the storage models."""
    db = Database(str(tmp_path / "schema.sqlite3"))
    db.init_db()

    inspector = inspect(db.engine)
    assert {"sources", "events", "claims", "reviews"} <= set(
        inspector.get_table_names()
    )


@pytest.mark.parametrize(
    ("objects", "table", "column", "pk_id", "expected"),
    [
        ([_source()], "sources", "type", "test-source-1", "RSS"),
        ([_event()], "events", "verification_status", "test-event-1", "PROBABLE"),
        (_claim(), "claims", "verification_status", "test-claim-1", "ALLEGED"),
        (_review(), "reviews", "status", "test-review-1", "PENDING"),
    ],
)
def test_declared_enums_persist_as_declared(
    tmp_path, objects, table, column, pk_id, expected
):
    """Enum-backed columns store the declared enum value in SQLite."""
    db = Database(str(tmp_path / f"{table}.sqlite3"))
    db.init_db()
    session = db.get_session_sync()
    try:
        session.add_all(objects)
        session.commit()

        table_obj = Base.metadata.tables[table]
        stored = session.execute(
            select(table_obj.c[column]).where(table_obj.c.id == pk_id)
        ).scalar_one()
        # SQLAlchemy stores the enum member name in SQLite and maps it back on read.
        assert getattr(stored, "name", stored) == expected
    finally:
        session.close()
