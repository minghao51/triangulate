"""Tests for Party classifier agent."""

import pytest
from unittest.mock import patch
from src.ai.agents.party_classifier import classify_parties


@pytest.mark.asyncio
async def test_classify_parties_falls_back_to_observable_classification():
    """With no API key the observable fallback still classifies the entities."""
    article = {
        "title": "Test Article",
        "content": "Test content about US and America...",
    }
    entities = ["US", "America"]

    with patch("src.ai.agents.party_classifier.os.getenv", return_value=None):
        result = await classify_parties(article, entities)

    assert set(result.keys()) >= {"parties"}
    parties = result["parties"]
    assert isinstance(parties, list)
    assert {party["canonical_name"] for party in parties} == {"US", "America"}
    aliases = {
        alias
        for party in parties
        for alias in party.get("aliases", [])
    }
    assert aliases == {"US", "America"}
    assert all(party.get("reasoning") for party in parties)


@pytest.mark.asyncio
async def test_classify_parties_with_empty_entities():
    """Test that empty entities returns empty parties."""
    article = {"title": "Test", "content": "Content"}
    entities = []

    result = await classify_parties(article, entities)

    assert result["parties"] == []

