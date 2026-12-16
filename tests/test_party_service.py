"""Tests for Party service."""

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from src.storage.models import Base, Party
from src.storage.party_service import PartyService


@pytest.fixture
def db_session():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    session = Session()
    yield session
    session.close()


@pytest.fixture
def production_session():
    """Mirror ``Database.SessionLocal`` (autoflush=False) used by the app."""
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    session = Session()
    yield session
    session.close()


def test_create_parties_from_llm_output(db_session):
    """Service creates parties from LLM classification output."""
    service = PartyService(db_session)

    llm_output = {
        "parties": [
            {
                "canonical_name": "United States",
                "aliases": ["US", "America", "Trump"],
                "reasoning": "All refer to US government",
            },
            {
                "canonical_name": "Iran",
                "aliases": ["Iran", "Tehran"],
                "reasoning": "Iran references",
            },
        ]
    }

    parties = service.create_parties("event-1", llm_output)

    assert len(parties) == 2
    assert parties[0].canonical_name == "United States"
    assert parties[0].aliases == ["US", "America", "Trump"]
    assert parties[1].canonical_name == "Iran"


@pytest.mark.parametrize(
    ("entity", "expected_id"),
    [
        ("United States", "party-1"),
        ("US", "party-1"),
        ("UnknownCountry", None),
    ],
)
def test_normalize_entity(db_session, entity, expected_id):
    """Service resolves canonical names and aliases and returns None when unknown."""
    service = PartyService(db_session)

    party = Party(
        id="party-1",
        canonical_name="United States",
        aliases=["US", "America"],
        event_id="event-1",
    )
    db_session.add(party)
    db_session.commit()

    result = service.normalize_entity(entity, "event-1")
    if expected_id is None:
        assert result is None
    else:
        assert result is not None
        assert result.id == expected_id


def test_get_party_mapping(db_session):
    """Service returns entity to party ID mapping."""
    service = PartyService(db_session)

    party1 = Party(
        id="party-1",
        canonical_name="United States",
        aliases=["US", "America"],
        event_id="event-1",
    )
    party2 = Party(
        id="party-2", canonical_name="Iran", aliases=["Tehran"], event_id="event-1"
    )
    db_session.add_all([party1, party2])
    db_session.commit()

    mapping = service.get_party_mapping("event-1")

    # Check canonical names are mapped
    assert mapping["United States"] == "party-1"
    assert mapping["Iran"] == "party-2"
    # Check aliases are mapped
    assert mapping["US"] == "party-1"
    assert mapping["America"] == "party-1"
    assert mapping["Tehran"] == "party-2"


def test_create_parties_reuses_global_party(db_session):
    """Creating the same canonical party for a later event should update rather than fail."""
    service = PartyService(db_session)

    existing = Party(
        id="party-1",
        canonical_name="United States",
        aliases=["US"],
        event_id="event-1",
    )
    db_session.add(existing)
    db_session.commit()

    parties = service.create_parties(
        "event-2",
        {
            "parties": [
                {
                    "canonical_name": "United States",
                    "aliases": ["America"],
                    "reasoning": "Merged canonical record",
                }
            ]
        },
    )

    assert len(parties) == 1
    assert parties[0].id == "party-1"
    assert parties[0].event_id == "event-2"
    assert parties[0].aliases == ["US", "America", "United States"]


def test_create_parties_dedupes_duplicate_canonical_name_in_one_batch(
    production_session,
):
    """One batch naming the same party twice must merge, not collide on commit."""
    service = PartyService(production_session)

    created = service.create_parties(
        "event-1",
        {
            "parties": [
                {
                    "canonical_name": "United States",
                    "aliases": ["US"],
                    "reasoning": "First mention",
                },
                {
                    "canonical_name": "United States",
                    "aliases": ["America"],
                    "reasoning": "Second mention",
                },
            ]
        },
    )

    stored = list(
        production_session.execute(
            select(Party).where(Party.canonical_name == "United States")
        ).scalars()
    )
    assert len(stored) == 1
    assert {"US", "America"} <= set(stored[0].aliases)
    assert created
    assert all(party.id == stored[0].id for party in created)
    mapping = service.get_party_mapping("event-1")
    assert mapping["United States"] == stored[0].id
    assert mapping["US"] == stored[0].id
    assert mapping["America"] == stored[0].id


def test_create_parties_allows_entry_without_aliases(db_session):
    """An LLM party entry with no aliases list is still a party, not a crash."""
    service = PartyService(db_session)

    created = service.create_parties(
        "event-1",
        {"parties": [{"canonical_name": "Iran", "reasoning": "No alias list"}]},
    )

    assert len(created) == 1
    assert created[0].canonical_name == "Iran"
    assert isinstance(created[0].aliases, list)
    resolved = service.normalize_entity("Iran", "event-1")
    assert resolved is not None
    assert resolved.id == created[0].id


def test_global_party_fallback_for_other_event(db_session):
    """Lookup and mapping fall back to global parties when no parties are event-scoped."""
    service = PartyService(db_session)

    party = Party(
        id="party-1",
        canonical_name="United States",
        aliases=["US", "America"],
        event_id="event-2",
    )
    db_session.add(party)
    db_session.commit()

    result = service.normalize_entity("US", "event-1")
    assert result is not None
    assert result.id == "party-1"

    mapping = service.get_party_mapping("event-1")
    assert mapping["United States"] == "party-1"
    assert mapping["US"] == "party-1"
