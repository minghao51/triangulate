"""Tests for AI agents."""

from src.ai.agents.classifier import classify_verification, classify_event_verification


def test_classify_verification():
    """Test verification classification."""
    claim_high_confidence = {
        "confidence": "HIGH",
    }

    # High confidence with multiple sources should be CONFIRMED
    status = classify_verification(claim_high_confidence, source_count=2)
    assert status == "CONFIRMED"

    # High confidence with single source should be PROBABLE
    status = classify_verification(claim_high_confidence, source_count=1)
    assert status == "PROBABLE"

    # Low confidence should be ALLEGED
    claim_low_confidence = {"confidence": "LOW"}
    status = classify_verification(claim_low_confidence, source_count=2)
    assert status == "ALLEGED"


def test_classify_event_verification():
    """Test event verification classification."""
    claims_confirmed = [
        {"verification_status": "CONFIRMED"},
        {"verification_status": "CONFIRMED"},
        {"verification_status": "PROBABLE"},
    ]

    status = classify_event_verification(claims_confirmed, narrative_count=1)
    assert status == "CONFIRMED"

    # Contested claims - need more than 1/3 to be CONTESTED
    claims_contested = [
        {"verification_status": "CONTESTED"},
        {"verification_status": "ALLEGED"},
        {"verification_status": "CONTESTED"},
    ]

    status = classify_event_verification(claims_contested, narrative_count=3)
    assert status == "CONTESTED"
