"""A06 human-labelled analysis-quality evaluation set.

This is a **policy regression** set, not a provider-quality measurement. Every
case is a hand-labelled expectation over deterministic in-process inputs: no
model, provider, network or live database is involved. The fixture files record
the expected outcome, the provenance of the input and the limits of the claim.

Three families are covered, as the card requires:

* validated-empty versus fallback/unusable extraction;
* duplicated/syndicated sources versus genuinely distinct records;
* contradiction versus attributed reporting.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from src.ai.agents.classifier import classify_event_verification
from src.cases.provenance import (
    build_source_summary,
    source_member_from_observation,
)
from src.cases.service import analysis_observation, analysis_publication_decision

FIXTURE_DIR = Path(__file__).parent / "fixtures" / "analysis_quality"


def load_fixture(name: str) -> dict[str, Any]:
    return json.loads((FIXTURE_DIR / name).read_text(encoding="utf-8"))


def score(label: str, expected: Any, actual: Any) -> list[str]:
    """Return human-readable mismatches; an empty list is a pass."""
    if expected == actual:
        return []
    return [f"{label}: expected {expected!r}, got {actual!r}"]


# ---------------------------------------------------------------------------
# Family 1: validated empty versus fallback/unusable extraction.
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "case",
    load_fixture("extraction_outcomes.json")["cases"],
    ids=lambda case: case["id"],
)
def test_extraction_outcome_labels(case: dict[str, Any]) -> None:
    observation = analysis_observation(
        case["events"],
        case["article_scope"],
        preserved_claim_count=case.get("preserved_claim_count", 0),
    )
    decision = analysis_publication_decision(observation)
    expected = case["expected"]
    failures: list[str] = []
    failures += score("coverage", expected["coverage"], observation["coverage"])
    failures += score("usable", expected["usable"], observation["counts"]["usable"])
    failures += score(
        "validatedEmpty",
        expected["validatedEmpty"],
        observation["counts"]["validatedEmpty"],
    )
    failures += score("fallback", expected["fallback"], observation["counts"]["fallback"])
    failures += score("withhold", expected["withhold"], decision["withhold"])
    missing = sorted(set(expected["reasonCodes"]) - set(observation["reasonCodes"]))
    failures += score("missing reason codes", [], missing)
    if case.get("preserved_claim_count"):
        failures += score(
            "preservedClaimCount",
            case["preserved_claim_count"],
            observation["preservedClaimCount"],
        )
        # Preserved claims never upgrade the verdict.
        failures += score("usable with preserved claims", 0, observation["counts"]["usable"])
    assert not failures, "; ".join(failures)


# ---------------------------------------------------------------------------
# Family 2: syndicated/duplicated sources versus genuinely distinct records.
# ---------------------------------------------------------------------------


def _source_member(article: dict[str, Any]):
    """Build a production source member from one fixture article."""
    return source_member_from_observation(
        evidence={
            "id": article["id"],
            "publisher": None,
            "originUrl": article["url"],
            "canonicalUrl": article["url"],
            "captureMetadata": article["metadata"],
        },
        capture={"id": f"capture-{article['id']}"},
        capture_text=article["text"],
    )


@pytest.mark.parametrize(
    "case",
    load_fixture("source_independence.json")["cases"],
    ids=lambda case: case["id"],
)
def test_source_independence_labels(case: dict[str, Any]) -> None:
    left, right = case["articles"]
    summary = build_source_summary(
        case_id="fixture",
        scope="case",
        claim_id=None,
        claim_signature=None,
        members=[_source_member(left), _source_member(right)],
    )
    expected = case["expected"]
    same_group = summary["dependency_group_count"] == 1
    actual_reason = None
    if same_group:
        reasons = summary["groups"][0]["reasons"]
        if expected["reason_code"] in reasons:
            actual_reason = expected["reason_code"]
    failures = score("same_group", expected["same_group"], same_group)
    failures += score("reason_code", expected["reason_code"], actual_reason)
    if expected["same_group"] is False:
        failures += score("independence_status", "unknown", summary["independence_status"])
    assert not failures, "; ".join(failures)


# ---------------------------------------------------------------------------
# Family 3: contradiction versus attributed reporting.
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "case",
    load_fixture("attribution.json")["cases"],
    ids=lambda case: case["id"],
)
def test_attribution_labels(case: dict[str, Any]) -> None:
    claims = case["claims"]
    status = classify_event_verification(claims, case["narrative_count"])
    expected = case["expected"]
    failures = score("event_status", expected["event_status"], status)
    failures += score("claim_count", expected["claim_count"], len(claims))
    failures += score(
        "contested",
        expected["contested"],
        any(claim.get("verification_status") == "CONTESTED" for claim in claims)
        and status == "CONTESTED",
    )
    assert not failures, "; ".join(failures)


# ---------------------------------------------------------------------------
# Scoring summary: every labelled case is expected to pass.
# ---------------------------------------------------------------------------


def test_evaluation_set_is_complete_and_deterministic() -> None:
    minimum_labelled_cases = {
        "extraction_outcomes": 3,
        "source_independence": 3,
        "attribution": 3,
    }
    # Scoring is pass/fail per labelled case; there is no tunable threshold and
    # no tolerance band, because the inputs are synthetic and deterministic.
    for name, minimum in minimum_labelled_cases.items():
        fixture = load_fixture(f"{name}.json")
        assert fixture["version"] == "analysis-quality-eval-v1"
        assert fixture["limits"], f"{name} must state its scoring limits"
        cases = fixture["cases"]
        assert len(cases) >= minimum, f"{name} has fewer than {minimum} labelled cases"
        for case in cases:
            assert case["label"], f"{case['id']} has no human label"
            assert case["expected"], f"{case['id']} has no expected outcome"
