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
    LIMITATIONS as PROVENANCE_LIMITATIONS,
    copy_fingerprint,
    normalize_source_url,
    resolve_publisher_identity,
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


def test_every_extraction_fixture_is_labelled() -> None:
    fixture = load_fixture("extraction_outcomes.json")
    assert fixture["limits"], "a fixture set must state its scoring limits"
    assert fixture["cases"], "a fixture set must contain labelled cases"
    for case in fixture["cases"]:
        assert case["label"], f"{case['id']} has no human label"
        assert case["expected"], f"{case['id']} has no expected outcome"


# ---------------------------------------------------------------------------
# Family 2: syndicated/duplicated sources versus genuinely distinct records.
# ---------------------------------------------------------------------------


def dependency_reason(left: dict[str, Any], right: dict[str, Any]) -> str | None:
    """The deterministic P01-v1 reason two records share one dependency group."""
    canonical_left = normalize_source_url(left["url"])
    canonical_right = normalize_source_url(right["url"])
    if canonical_left is not None and canonical_left == canonical_right:
        return "same_source_url"
    identity_left = resolve_publisher_identity(
        publisher=None, source_url=left["url"], metadata_sources=(left["metadata"],)
    )
    identity_right = resolve_publisher_identity(
        publisher=None, source_url=right["url"], metadata_sources=(right["metadata"],)
    )
    if identity_left.key is not None and identity_left.key == identity_right.key:
        return "same_publisher"
    left_fingerprint, _ = copy_fingerprint(left["text"])
    right_fingerprint, _ = copy_fingerprint(right["text"])
    if left_fingerprint is not None and left_fingerprint == right_fingerprint:
        return "identical_normalized_capture"
    return None


@pytest.mark.parametrize(
    "case",
    load_fixture("source_independence.json")["cases"],
    ids=lambda case: case["id"],
)
def test_source_independence_labels(case: dict[str, Any]) -> None:
    left, right = case["articles"]
    reason = dependency_reason(left, right)
    expected = case["expected"]
    failures = score(
        "reason_code", expected["reason_code"], reason
    ) + score("same_group", expected["same_group"], reason is not None)
    assert not failures, "; ".join(failures)


def test_source_fixture_records_the_v1_limit() -> None:
    fixture = load_fixture("source_independence.json")
    limits = " ".join(fixture["limits"]).lower()
    assert "not proof of independence" in limits
    assert "near-duplicate" in limits
    # The provisional host key is the policy the evaluation is scored against.
    assert any("provisional host key" in line for line in PROVENANCE_LIMITATIONS)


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


def test_attribution_fixture_states_it_is_not_a_verdict() -> None:
    fixture = load_fixture("attribution.json")
    limits = " ".join(fixture["limits"]).lower()
    assert "never a finding" in limits


# ---------------------------------------------------------------------------
# Scoring summary: every labelled case is expected to pass.
# ---------------------------------------------------------------------------


def test_evaluation_set_is_complete_and_deterministic() -> None:
    totals = {
        "extraction_outcomes": len(load_fixture("extraction_outcomes.json")["cases"]),
        "source_independence": len(load_fixture("source_independence.json")["cases"]),
        "attribution": len(load_fixture("attribution.json")["cases"]),
    }
    assert totals == {
        "extraction_outcomes": 6,
        "source_independence": 3,
        "attribution": 3,
    }
    # Scoring is pass/fail per labelled case; there is no tunable threshold and
    # no tolerance band, because the inputs are synthetic and deterministic.
    for name in ("extraction_outcomes", "source_independence", "attribution"):
        fixture = load_fixture(f"{name}.json")
        assert fixture["version"] == "analysis-quality-eval-v1"
        for case in fixture["cases"]:
            assert case["label"] and case["expected"]
