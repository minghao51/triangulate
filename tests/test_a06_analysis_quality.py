"""A06: analysis-quality observation and report publication policy.

Every test runs the real ``run_case`` orchestration against a disposable
database and deterministic in-process stubs for the feed fetcher and the
article workflow. No provider, network or live database is touched.

The audited scenario: in autonomous mode a synthetic extraction fallback
produced zero claims, an open parse-failure exception, a published report and a
grouped run ``succeeded`` / ``complete_requested_scope``. These tests pin the
approved policy instead:

* a validated empty extraction is a usable analysis result;
* mixed usable/unusable work publishes with a degraded disclosure;
* a non-empty requested scope with no usable analysis result never publishes,
  never advances the successful baseline, and never replaces a prior report;
* a report-only rerun records reused analysis as not fresh (or unknown);
* an unobserved/legacy run keeps its previous publication behaviour.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from src.cases import TopicCaseService
from src.http.app import app
from src.http.dependencies import get_case_service
from src.ingester.topic_fetcher import describe_source_outcomes
from src.storage import (
    CaseSnapshot,
    CaseStageName,
    CaseStatus,
    Claim,
    Event,
    InvestigationCoverage,
    InvestigationRun,
    InvestigationRunStatus,
    TopicCase,
)
from tests.test_r01_investigation_runs import make_service

ARTICLE_A = {
    "url": "https://example.com/a",
    "title": "Article A",
    "source": "Example",
    "published_at": "2026-03-08T12:00:00+00:00",
    "content": "Alpha and Beta disagree about article A.",
    "relevance_score": 0.9,
}
ARTICLE_B = {
    "url": "https://example.com/b",
    "title": "Article B",
    "source": "Example",
    "published_at": "2026-03-08T13:00:00+00:00",
    "content": "Alpha and Beta disagree about article B.",
    "relevance_score": 0.8,
}

ANALYSIS_KEYS = {
    "version",
    "observed",
    "coverage",
    "counts",
    "reasonCodes",
    "articles",
    "preservedClaimCount",
    "fresh",
    "reusedFromRunId",
    "exactContent",
}

EXTRACTION_BASE = {
    "quote_proposals_trusted": False,
    "scope_start": 0,
    "scope_end": 40,
    "body_char_count": 40,
    "input_limit": 20000,
    "source_available": True,
}


def fetch_payload(articles: list[dict]) -> dict:
    outcome = {
        "source_name": "Example",
        "source_url": "https://example.com/feed.xml",
        "source_type": "rss",
        "fetch_strategy": "rss",
        "status": "success_with_items",
        "attempted": True,
        "article_count": len(articles),
        "error": None,
        "warning": None,
        "reason": None,
    }
    summary = describe_source_outcomes([outcome], requested_count=1)
    return {
        "articles": [dict(article) for article in articles],
        "conflict": "ukraine_war",
        "queries_generated": ["alpha"],
        "source_plan": [{"name": "Example"}],
        "source_plan_total": 1,
        "source_outcomes": [outcome],
        "sources_used": ["Example"],
        "articles_fetched": len(articles),
        "articles_processed": len(articles),
        "acquisition_coverage": summary["coverage"],
        "acquisition_counts": summary["counts"],
    }


def _base_event(article: dict) -> dict:
    return {
        "id": "temporary",
        "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
        "title": article["title"],
        "summary": article["content"][:500],
        "verification_status": "ALLEGED",
        "claims": [],
        "narratives": [],
        "parties": [],
    }


def valid_event(article: dict) -> dict:
    event = _base_event(article)
    event["claims"] = [
        {
            "claim": f"Claim for {article['title']}",
            "who": ["Alpha"],
            "verification_status": "ALLEGED",
        }
    ]
    event["extraction_outcome"] = {
        **EXTRACTION_BASE,
        "status": "valid",
        "quote_proposals_trusted": True,
        "reason": "structured_output",
    }
    return event


def empty_event(article: dict) -> dict:
    event = _base_event(article)
    event["extraction_outcome"] = {
        **EXTRACTION_BASE,
        "status": "empty",
        "reason": "explicit_empty_list",
    }
    return event


def legacy_event(article: dict) -> dict:
    """A compatibility caller that supplies claims but no outcome metadata."""
    event = _base_event(article)
    event["claims"] = [
        {
            "claim": f"Legacy claim for {article['title']}",
            "who": ["Alpha"],
            "verification_status": "ALLEGED",
        }
    ]
    return event


class Harness:
    """Per-article extraction stub keyed by article URL."""

    def __init__(self, service: TopicCaseService, monkeypatch, articles):
        self.service = service
        self.modes: dict[str, str] = {}
        payload = fetch_payload(articles)

        async def fake_fetch(*args, **kwargs):
            return payload

        async def fake_process(article):
            mode = self.modes.get(article.get("link", ""), "valid")
            if mode == "fallback":
                return None
            if mode == "empty":
                return empty_event(article)
            if mode == "legacy":
                return legacy_event(article)
            return valid_event(article)

        monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)
        monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)


def all_mode(harness: Harness, articles: list[dict], mode: str) -> None:
    harness.modes = {article["url"]: mode for article in articles}


def db_session():
    from src.storage import get_database

    return get_database().get_session_sync()


def runs_for(case_id: str) -> list[InvestigationRun]:
    session = db_session()
    try:
        return list(
            session.execute(
                select(InvestigationRun)
                .where(InvestigationRun.case_id == case_id)
                .order_by(InvestigationRun.sequence)
            )
            .scalars()
            .all()
        )
    finally:
        session.close()


def snapshot_for_run(run_id: str) -> CaseSnapshot | None:
    session = db_session()
    try:
        return (
            session.execute(
                select(CaseSnapshot).where(CaseSnapshot.investigation_run_id == run_id)
            )
            .scalars()
            .first()
        )
    finally:
        session.close()


def case_row(case_id: str) -> TopicCase:
    session = db_session()
    try:
        return session.get(TopicCase, case_id)
    finally:
        session.close()


def claim_count(case_id: str) -> int:
    session = db_session()
    try:
        return len(
            session.execute(
                select(Claim).join(Event, Claim.event_id == Event.id).where(
                    Event.case_id == case_id
                )
            )
            .scalars()
            .all()
        )
    finally:
        session.close()


def report_metadata(case_id: str, run_id: str) -> dict:
    case = case_row(case_id)
    path = (
        Path(case.report_path).parent / "topic_analysis.json"
        if case.report_path
        else None
    )
    assert path is not None and path.exists(), "expected a published report bundle"
    return json.loads(path.read_text(encoding="utf-8"))["metadata"]


def analysis_of(run: InvestigationRun) -> dict:
    details = run.coverage_details or {}
    analysis = details.get("analysis")
    assert isinstance(analysis, dict), "run coverage_details carries no analysis observation"
    assert ANALYSIS_KEYS.issubset(set(analysis)), sorted(set(analysis))
    return analysis


def run_at(case_id: str, index: int) -> InvestigationRun:
    return runs_for(case_id)[index]


async def run_autonomous(service, tmp_path, query="Analysis quality", **kwargs):
    return await service.run_case(
        query=query,
        output_dir=tmp_path,
        conflict="ukraine_war",
        automation_mode="autonomous",
        **kwargs,
    )


# ---------------------------------------------------------------------------
# 1. Validated empty is a valid analysis result.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_validated_empty_extraction_is_a_complete_valid_analysis(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch, [ARTICLE_A])
    all_mode(harness, [ARTICLE_A], "empty")

    case = await run_autonomous(service, tmp_path)
    run = run_at(case.id, 0)
    analysis = analysis_of(run)

    assert run.status == InvestigationRunStatus.SUCCEEDED
    assert run.coverage == InvestigationCoverage.COMPLETE_REQUESTED_SCOPE
    assert analysis["observed"] is True
    assert analysis["coverage"] == "complete"
    assert analysis["counts"]["validatedEmpty"] == 1
    assert analysis["counts"]["fallback"] == 0
    assert analysis["reasonCodes"] == ["explicit_empty_list"]
    assert analysis["fresh"] is True
    assert analysis["exactContent"] is True
    assert snapshot_for_run(run.id) is not None
    assert report_metadata(case.id, run.id)["analysis"]["coverage"] == "complete"
    # A validated empty result is not a parse failure.
    queue = case_row(case.id).metadata_json["exception_queue"]
    assert [item for item in queue if item.get("type") == "parse_failure"] == []


# ---------------------------------------------------------------------------
# 2. Mixed usable/unusable publishes with a degraded disclosure.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_mixed_analysis_publishes_with_degraded_disclosure(monkeypatch, tmp_path):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch, [ARTICLE_A, ARTICLE_B])
    harness.modes = {ARTICLE_A["url"]: "valid", ARTICLE_B["url"]: "fallback"}

    case = await run_autonomous(service, tmp_path)
    run = run_at(case.id, 0)
    analysis = analysis_of(run)

    assert run.status == InvestigationRunStatus.SUCCEEDED
    assert snapshot_for_run(run.id) is not None
    assert analysis["coverage"] == "partial"
    assert analysis["counts"] == {
        **analysis["counts"],
        "requested": 2,
        "attempted": 2,
        "valid": 1,
        "validatedEmpty": 0,
        "fallback": 1,
        "unavailable": 0,
        "unknown": 0,
        "skipped": 0,
        "unattempted": 0,
        "eventsWithClaims": 1,
        "usable": 1,
    }
    assert "no_claims_extracted" in analysis["reasonCodes"]
    assert "degraded_analysis" in analysis["reasonCodes"]
    notice = analysis.get("notice") or ""
    assert notice.startswith("Degraded analysis:")
    assert "2 requested article(s)" in notice
    assert "not fresh analysis" in notice

    metadata = report_metadata(case.id, run.id)
    assert metadata["analysis"]["coverage"] == "partial"
    assert metadata["analysis"]["notice"] == analysis["notice"]
    # The acquisition axis is unchanged: retrieval still covered its scope.
    assert run.coverage == InvestigationCoverage.COMPLETE_REQUESTED_SCOPE
    assert run.coverage_details["retrievalCoverage"] == "complete_requested_scope"


# ---------------------------------------------------------------------------
# 3. Non-empty scope with no usable result never publishes or advances.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_all_fallback_withholds_publication_and_preserves_prior_report(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch, [ARTICLE_A])
    all_mode(harness, [ARTICLE_A], "valid")
    first = await run_autonomous(service, tmp_path, query="Withhold case")
    first_run = run_at(first.id, 0)
    prior_report = case_row(first.id).report_path
    prior_claims = claim_count(first.id)
    assert prior_report is not None
    assert prior_claims == 1

    all_mode(harness, [ARTICLE_A], "fallback")
    # A fresh recompute (a resume is refused after a terminal success).
    await service.rerun_case(
        first.id, start_stage=CaseStageName.RETRIEVE, output_dir=tmp_path
    )

    runs = runs_for(first.id)
    assert len(runs) == 2
    withheld = runs[1]
    analysis = analysis_of(withheld)

    assert withheld.status == InvestigationRunStatus.FAILED
    assert withheld.coverage == InvestigationCoverage.FAILED
    error = withheld.error_json or {}
    assert error.get("stage") == "INVESTIGATE"
    assert error.get("reasonCode") == "no_usable_analysis"
    assert analysis["coverage"] == "none"
    assert analysis["counts"]["fallback"] == 1
    assert analysis["counts"]["usable"] == 0
    assert analysis["withheld"] is True

    # Nothing was published for the failed run.
    assert snapshot_for_run(withheld.id) is None
    case = case_row(first.id)
    assert case.report_path == prior_report
    assert case.status == CaseStatus.FAILED
    assert claim_count(first.id) == prior_claims

    # The failed run stays visible in the run history with its diagnostics.
    listing = service.get_investigation_runs(first.id, limit=25, offset=0) or {}
    items = listing.get("items") or []
    # Newest grouped run first; the failed attempt stays visible, not hidden.
    assert [item["id"] for item in items] == [withheld.id, first_run.id]
    assert items[0]["status"] == "failed"

    # Retained exception diagnostics are promoted, not discarded.
    queue = case_row(first.id).metadata_json["exception_queue"]
    promoted = [
        item
        for item in queue
        if item.get("type") == "parse_failure"
        and item.get("status") == "open"
        and item.get("severity") == "high"
        and (item.get("details") or {}).get("reason_code") == "no_usable_analysis"
    ]
    assert promoted, queue


@pytest.mark.asyncio
async def test_all_fallback_without_prior_report_publishes_nothing(monkeypatch, tmp_path):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch, [ARTICLE_A])
    all_mode(harness, [ARTICLE_A], "fallback")

    case = await run_autonomous(service, tmp_path, query="No prior report")
    run = run_at(case.id, 0)

    assert run.status == InvestigationRunStatus.FAILED
    assert run.coverage == InvestigationCoverage.FAILED
    assert snapshot_for_run(run.id) is None
    assert case_row(case.id).report_path is None
    assert case_row(case.id).status == CaseStatus.FAILED
    assert not (tmp_path / "cases" / "no-prior-report" / "runs").exists()


@pytest.mark.asyncio
async def test_replay_from_investigate_is_the_operator_retry(monkeypatch, tmp_path):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch, [ARTICLE_A])
    all_mode(harness, [ARTICLE_A], "fallback")
    failed = await run_autonomous(service, tmp_path, query="Retry case")
    assert runs_for(failed.id)[0].status == InvestigationRunStatus.FAILED

    all_mode(harness, [ARTICLE_A], "valid")
    await service.rerun_case(
        failed.id,
        start_stage=CaseStageName.INVESTIGATE,
        intent="replay",
        output_dir=tmp_path,
    )

    retry = runs_for(failed.id)[1]
    assert retry.requested_start_stage == CaseStageName.INVESTIGATE
    assert retry.status == InvestigationRunStatus.SUCCEEDED
    analysis = analysis_of(retry)
    assert analysis["coverage"] == "complete"
    assert analysis["counts"]["valid"] == 1
    assert snapshot_for_run(retry.id) is not None
    assert case_row(failed.id).report_path is not None


# ---------------------------------------------------------------------------
# 4. Legacy / unobserved analysis keeps publishing and stays unknown.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_legacy_unobserved_analysis_is_unknown_and_still_publishes(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch, [ARTICLE_A])
    all_mode(harness, [ARTICLE_A], "legacy")

    case = await run_autonomous(service, tmp_path, query="Legacy case")
    run = run_at(case.id, 0)
    analysis = analysis_of(run)

    assert run.status == InvestigationRunStatus.SUCCEEDED
    assert analysis["coverage"] == "unknown"
    assert analysis["observed"] is True
    assert analysis["counts"]["unknown"] == 1
    assert analysis["counts"]["valid"] == 0
    assert analysis["fresh"] is True
    assert analysis["articles"][0]["fresh"] is None
    assert "analysis_unobserved" in analysis["reasonCodes"]
    assert snapshot_for_run(run.id) is not None


@pytest.mark.asyncio
async def test_zero_article_scope_is_not_a_withheld_run(monkeypatch, tmp_path):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch, [ARTICLE_A])
    all_mode(harness, [ARTICLE_A], "valid")

    # Retrieval succeeds; the recorded selection is legitimately empty.
    case = await run_autonomous(service, tmp_path, query="Nothing selected", max_articles=0)
    run = run_at(case.id, 0)
    analysis = analysis_of(run)

    assert run.status == InvestigationRunStatus.SUCCEEDED
    assert analysis["counts"]["requested"] == 0
    assert analysis["counts"]["usable"] == 0
    assert analysis["coverage"] == "complete"
    assert analysis["counts"]["requested"] == 0
    assert "no_articles_selected" in analysis["reasonCodes"]
    assert "analysed nothing" in (analysis.get("notice") or "")
    assert snapshot_for_run(run.id) is not None


# ---------------------------------------------------------------------------
# 5. Report-only rerun provenance: reused analysis is never "fresh".
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_report_only_rerun_records_reused_analysis(monkeypatch, tmp_path):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch, [ARTICLE_A])
    all_mode(harness, [ARTICLE_A], "valid")
    case = await run_autonomous(service, tmp_path, query="Report only")
    first_run = run_at(case.id, 0)

    await service.rerun_case(
        case.id, start_stage=CaseStageName.REPORT, output_dir=tmp_path
    )
    second_run = run_at(case.id, 1)
    analysis = analysis_of(second_run)

    assert CaseStageName.INVESTIGATE not in analysis_observed_stages(second_run)
    assert analysis["fresh"] is False
    assert analysis["reusedFromRunId"] == first_run.id
    assert analysis["coverage"] == "complete"
    assert analysis["counts"]["valid"] == 1
    assert "reused_analysis" in analysis["reasonCodes"]
    assert snapshot_for_run(second_run.id) is not None


def analysis_observed_stages(run: InvestigationRun) -> set[str]:
    return {
        item.get("stage") for item in (run.coverage_details or {}).get("stageOutcomes", [])
    }


# ---------------------------------------------------------------------------
# 6. Report provenance read model.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_current_report_dto_exposes_generating_run_and_analysis(monkeypatch, tmp_path):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch, [ARTICLE_A])
    all_mode(harness, [ARTICLE_A], "valid")
    case = await run_autonomous(service, tmp_path, query="Provenance case")
    run = run_at(case.id, 0)

    app.dependency_overrides[get_case_service] = lambda: service
    try:
        client = TestClient(app)
        report = client.get(f"/api/cases/{case.id}/report").json()
        assert report["status"] == "generated"
        assert report["generatingRunId"] == run.id
        assert report["publishedAt"]
        assert report["analysis"]["coverage"] == "complete"
        assert report["analysis"]["counts"]["valid"] == 1
        assert report["analysis"]["version"] == "analysis-observation-v1"
    finally:
        app.dependency_overrides.pop(get_case_service, None)


@pytest.mark.asyncio
async def test_legacy_report_provenance_is_unknown(monkeypatch, tmp_path):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch, [ARTICLE_A])
    all_mode(harness, [ARTICLE_A], "valid")
    case = await run_autonomous(service, tmp_path, query="Legacy provenance")
    run = run_at(case.id, 0)
    legacy_path = tmp_path / "legacy-report.md"
    legacy_path.write_text("# legacy\n", encoding="utf-8")
    session = db_session()
    try:
        row = session.get(TopicCase, case.id)
        assert row is not None
        row.report_path = str(legacy_path)
        session.commit()
    finally:
        session.close()

    app.dependency_overrides[get_case_service] = lambda: service
    try:
        client = TestClient(app)
        report = client.get(f"/api/cases/{case.id}/report").json()
        assert report["status"] == "generated"
        assert report["generatingRunId"] is None
        assert report["publishedAt"] is None
        assert report["analysis"] is None
    finally:
        app.dependency_overrides.pop(get_case_service, None)
    assert run.id  # the recorded run still exists; it is just not proven to be the publisher
