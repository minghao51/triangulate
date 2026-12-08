"""A05: resume, replay and recompute stage/scope selection.

Every test uses the real service against a disposable database and deterministic
in-process stubs for the fetcher/article workflow. The synthetic case has three
articles and a one-article triage limit, which is the audited scenario: a failed
``INVESTIGATE`` must resume at ``INVESTIGATE`` over the recorded one-article
selection, never at its successor and never over all stored articles.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import select

from src.cases.service import STAGE_ORDER
from src.ingester.topic_fetcher import describe_source_outcomes
from src.storage import (
    CaseArticle,
    CaseStageName,
    CaseStageRun,
    CaseStatus,
    CaseWriterConflict,
    Event,
    InvestigationCoverage,
    InvestigationRun,
    InvestigationRunStatus,
    InvestigationRunTrigger,
    TopicCase,
    claim_case_ownership,
    get_database,
    new_writer_token,
    read_case_owner,
    release_case_ownership,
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
ARTICLE_C = {
    "url": "https://example.com/c",
    "title": "Article C",
    "source": "Example",
    "published_at": "2026-03-08T14:00:00+00:00",
    "content": "Alpha and Beta disagree about article C.",
    "relevance_score": 0.7,
}
THREE_ARTICLES = [ARTICLE_A, ARTICLE_B, ARTICLE_C]


def source_outcome(article_count: int) -> dict:
    return {
        "source_name": "Example",
        "source_url": "https://example.com/feed.xml",
        "source_type": "rss",
        "fetch_strategy": "rss",
        "status": "success_with_items",
        "attempted": True,
        "article_count": article_count,
        "error": None,
        "warning": None,
        "reason": None,
    }


def fetch_payload(articles: list[dict]) -> dict:
    outcome = source_outcome(len(articles))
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


def process_payload(article: dict) -> dict:
    return {
        "id": "temporary",
        "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
        "title": article["title"],
        "summary": article["content"][:500],
        "verification_status": "CONTESTED",
        "claims": [
            {
                "claim": f"Claim for {article['title']}",
                "who": ["Alpha", "Beta"],
                "verification_status": "ALLEGED",
            }
        ],
        "narratives": [
            {
                "cluster_id": article["url"],
                "stance_summary": "Dispute narrative",
                "claim_count": 1,
            }
        ],
        "parties": [
            {"canonical_name": "Alpha", "aliases": ["Alpha"]},
            {"canonical_name": "Beta", "aliases": ["Beta"]},
        ],
    }


class Harness:
    """Mutable fetch/process stubs plus the exact inputs they observed."""

    def __init__(self, service, monkeypatch):
        self.service = service
        self.payload = fetch_payload(THREE_ARTICLES)
        self.fail_process = False
        self.processed: list[str] = []
        self.fetch_calls: list[dict] = []

        async def fake_fetch(*args, **kwargs):
            self.fetch_calls.append(dict(kwargs))
            return self.payload

        async def fake_process(article):
            url = article.get("link") or article.get("url")
            self.processed.append(url)
            if self.fail_process:
                raise RuntimeError("investigation boom")
            return process_payload(
                {
                    "url": url,
                    "title": article["title"],
                    "content": article["content"],
                }
            )

        monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)
        monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)

    def restore(self):
        self.fail_process = False
        self.processed.clear()


def _session(tmp_path: Path):
    return get_database().get_session_sync()


def runs_for(tmp_path: Path, case_id: str) -> list[InvestigationRun]:
    session = _session(tmp_path)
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


def stage_runs_for(tmp_path: Path, run_id: str) -> list[CaseStageRun]:
    session = _session(tmp_path)
    try:
        return list(
            session.execute(
                select(CaseStageRun)
                .where(CaseStageRun.investigation_run_id == run_id)
                .order_by(CaseStageRun.started_at)
            )
            .scalars()
            .all()
        )
    finally:
        session.close()


def selected_article_ids(tmp_path: Path, run_id: str) -> list[str]:
    session = _session(tmp_path)
    try:
        triage = (
            session.execute(
                select(CaseStageRun).where(
                    CaseStageRun.investigation_run_id == run_id,
                    CaseStageRun.stage_name == CaseStageName.TRIAGE,
                )
            )
            .scalars()
            .first()
        )
        assert triage is not None
        return list(triage.metrics_json.get("selected_article_ids") or [])
    finally:
        session.close()


def article_ids_by_url(tmp_path: Path, case_id: str) -> dict[str, str]:
    session = _session(tmp_path)
    try:
        return {
            article.url: article.id
            for article in session.execute(
                select(CaseArticle).where(CaseArticle.case_id == case_id)
            )
            .scalars()
            .all()
        }
    finally:
        session.close()


def events_for(tmp_path: Path, case_id: str) -> list[Event]:
    session = _session(tmp_path)
    try:
        return list(
            session.execute(select(Event).where(Event.case_id == case_id))
            .scalars()
            .all()
        )
    finally:
        session.close()


def overwrite_article_body(tmp_path: Path, case_id: str, url: str, body: str) -> None:
    session = _session(tmp_path)
    try:
        article = (
            session.execute(
                select(CaseArticle).where(
                    CaseArticle.case_id == case_id, CaseArticle.url == url
                )
            )
            .scalars()
            .one()
        )
        article.content = body
        article.raw_payload = {**(article.raw_payload or {}), "content": body}
        session.commit()
    finally:
        session.close()


@pytest.mark.asyncio
async def test_resume_after_failed_investigate_starts_at_failed_stage_with_exact_scope(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)
    harness.fail_process = True

    failed = await service.run_case(
        query="Bounded resume",
        output_dir=tmp_path,
        conflict="ukraine_war",
        max_articles=1,
    )
    first = runs_for(tmp_path, failed.id)[0]
    assert first.status == InvestigationRunStatus.FAILED
    assert first.error_json is not None
    assert first.error_json["stage"] == "INVESTIGATE"
    recorded = selected_article_ids(tmp_path, first.id)
    assert len(recorded) == 1
    all_ids = article_ids_by_url(tmp_path, failed.id)
    assert recorded == [all_ids[ARTICLE_A["url"]]]

    harness.restore()
    resumed = await service.rerun_case(failed.id, output_dir=tmp_path)

    runs = runs_for(tmp_path, failed.id)
    assert [run.sequence for run in runs] == [1, 2]
    second = runs[1]
    assert second.predecessor_run_id == first.id
    assert second.trigger == InvestigationRunTrigger.RERUN
    # Resume starts at the failed stage, not at its successor.
    assert second.requested_start_stage == CaseStageName.INVESTIGATE
    assert second.parameter_snapshot["rerunIntent"] == "resume"
    assert second.parameter_snapshot["sourceRunId"] == first.id
    assert second.parameter_snapshot["sourceCheckpoint"]["stage"] == "TRIAGE"
    assert second.parameter_snapshot["scopeCount"] == 1
    assert second.coverage_details["articleScope"]["selectedCount"] == 1
    assert second.coverage_details["articleScope"]["exactContent"] is True
    assert second.coverage_details["stageOutcomes"][0]["stage"] == "INVESTIGATE"
    assert second.status == InvestigationRunStatus.SUCCEEDED
    assert second.result_snapshot_id is not None

    # Exact ordered input, and no silent expansion to the other two articles.
    assert harness.processed == [ARTICLE_A["url"]]
    assert resumed.status == CaseStatus.REVIEW_READY
    assert {event.source_url for event in events_for(tmp_path, failed.id)} == {
        ARTICLE_A["url"]
    }
    # The failed invocation keeps its own terminal state and never publishes.
    unchanged = runs_for(tmp_path, failed.id)[0]
    assert unchanged.status == InvestigationRunStatus.FAILED
    assert unchanged.result_snapshot_id is None


@pytest.mark.asyncio
async def test_replay_uses_recorded_scope_while_recompute_fetches_fresh_scope(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)

    case = await service.run_case(
        query="Replay versus recompute",
        output_dir=tmp_path,
        conflict="ukraine_war",
        max_articles=1,
        automation_mode="autonomous",
    )
    initial = runs_for(tmp_path, case.id)[0]
    assert initial.status == InvestigationRunStatus.SUCCEEDED
    ids = article_ids_by_url(tmp_path, case.id)
    assert selected_article_ids(tmp_path, initial.id) == [ids[ARTICLE_A["url"]]]

    # Replay the recorded selection: same article, no retrieval call.
    harness.processed.clear()
    replayed = await service.rerun_case(
        case.id,
        start_stage=CaseStageName.INVESTIGATE,
        intent="replay",
        output_dir=tmp_path,
    )
    replay_run = runs_for(tmp_path, case.id)[1]
    assert replay_run.parameter_snapshot["rerunIntent"] == "replay"
    assert replay_run.parameter_snapshot["effectiveStartStage"] == "INVESTIGATE"
    assert replay_run.parameter_snapshot["sourceRunId"] == initial.id
    assert replay_run.coverage_details["articleScope"]["selectedArticleIds"] == [
        ids[ARTICLE_A["url"]]
    ]
    assert replay_run.coverage_details["articleScope"]["exactContent"] is True
    assert harness.processed == [ARTICLE_A["url"]]
    assert len(harness.fetch_calls) == 1  # no retrieval during replay

    # Recompute from the input-computing stage: new fetch, new selection recorded.
    harness.payload = fetch_payload(
        [
            {**ARTICLE_B, "relevance_score": 0.99},
            {**ARTICLE_C, "relevance_score": 0.98},
            {**ARTICLE_A, "relevance_score": 0.5},
        ]
    )
    harness.processed.clear()
    recomputed = await service.rerun_case(
        case.id,
        start_stage=CaseStageName.RETRIEVE,
        max_articles=1,
        output_dir=tmp_path,
    )
    recompute_run = runs_for(tmp_path, case.id)[2]
    assert recompute_run.parameter_snapshot["rerunIntent"] == "recompute"
    assert recompute_run.parameter_snapshot["effectiveStartStage"] == "RETRIEVE"
    assert recompute_run.parameter_snapshot["sourceRunId"] is None
    assert recompute_run.coverage_details["articleScope"]["selectedCount"] == 1
    assert recompute_run.coverage_details["articleScope"]["selectedArticleIds"] == [
        ids[ARTICLE_B["url"]]
    ]
    assert len(harness.fetch_calls) == 2
    assert harness.processed == [ARTICLE_B["url"]]
    assert replayed.report_path
    assert recomputed.report_path


@pytest.mark.asyncio
async def test_recompute_requested_at_investigate_clamps_to_triage_and_records_it(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)
    case = await service.run_case(
        query="Clamped recompute",
        output_dir=tmp_path,
        conflict="ukraine_war",
        max_articles=1,
        automation_mode="autonomous",
    )
    harness.processed.clear()
    await service.rerun_case(
        case.id,
        start_stage=CaseStageName.INVESTIGATE,
        max_articles=1,
        output_dir=tmp_path,
    )

    run = runs_for(tmp_path, case.id)[1]
    # The requested stage is recorded, but the effective stage recomputes the
    # selection it depends on instead of silently reading all articles.
    assert run.parameter_snapshot["requestedStartStage"] == "INVESTIGATE"
    assert run.parameter_snapshot["effectiveStartStage"] == "TRIAGE"
    assert run.requested_start_stage == CaseStageName.TRIAGE
    assert run.coverage_details["requestedStages"] == [
        "TRIAGE",
        "INVESTIGATE",
        "ARBITRATE",
        "REPORT",
    ]
    assert harness.processed == [ARTICLE_A["url"]]


@pytest.mark.asyncio
async def test_blocked_gate_resumes_one_stage_and_pauses_again(monkeypatch, tmp_path):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)
    case = await service.run_case(
        query="Blocked gate",
        output_dir=tmp_path,
        conflict="ukraine_war",
        confirmed_parties=["Alpha"],
        automation_mode="blocked",
    )
    first = runs_for(tmp_path, case.id)[0]
    assert first.status == InvestigationRunStatus.PAUSED
    assert first.coverage_details["pausedAfterStage"] == "BOOTSTRAP"

    resumed = await service.rerun_case(case.id, output_dir=tmp_path)
    second = runs_for(tmp_path, case.id)[1]
    assert second.parameter_snapshot["rerunIntent"] == "resume"
    assert second.requested_start_stage == CaseStageName.RETRIEVE
    assert second.status == InvestigationRunStatus.PAUSED
    assert second.coverage_details["pausedAfterStage"] == "RETRIEVE"
    assert resumed.current_stage == CaseStageName.RETRIEVE
    assert harness.processed == []


@pytest.mark.asyncio
async def test_safe_gate_requires_open_exceptions_resolved_before_resume(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    Harness(service, monkeypatch)
    case = await service.run_case(
        query="Safe gate",
        output_dir=tmp_path,
        conflict="ukraine_war",
        confirmed_parties=["Alpha"],
        automation_mode="safe",
    )
    first = runs_for(tmp_path, case.id)[0]
    assert first.status == InvestigationRunStatus.PAUSED
    open_exceptions = [
        item
        for item in case.metadata_json["exception_queue"]
        if item.get("status", "open") != "resolved"
    ]
    assert open_exceptions

    # No bypass: an unresolved gate condition refuses the resume and creates no
    # new run row.
    with pytest.raises(ValueError, match="open exception"):
        await service.rerun_case(case.id, output_dir=tmp_path)
    assert len(runs_for(tmp_path, case.id)) == 1

    for item in open_exceptions:
        service.update_exception_status(case.id, item["id"], action="resolve")
    await service.rerun_case(case.id, output_dir=tmp_path)
    second = runs_for(tmp_path, case.id)[1]
    assert second.requested_start_stage == CaseStageName.RETRIEVE


@pytest.mark.asyncio
async def test_last_stage_failure_resumes_at_report_and_retains_previous_report(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)
    case = await service.run_case(
        query="Last stage failure",
        output_dir=tmp_path,
        conflict="ukraine_war",
        max_articles=1,
        automation_mode="autonomous",
    )
    first = runs_for(tmp_path, case.id)[0]
    prior_report = case.report_path
    assert prior_report and Path(prior_report).exists()
    prior_snapshot = first.result_snapshot_id

    original_detail = service._build_case_detail_payload

    def exploding_detail(*args, **kwargs):
        raise RuntimeError("report boom")

    monkeypatch.setattr(service, "_build_case_detail_payload", exploding_detail)
    await service.rerun_case(
        case.id, start_stage=CaseStageName.REPORT, output_dir=tmp_path
    )
    failed = runs_for(tmp_path, case.id)[1]
    assert failed.status == InvestigationRunStatus.FAILED
    assert failed.error_json is not None
    assert failed.error_json["stage"] == "REPORT"
    assert failed.result_snapshot_id is None
    stored = service.get_case(case.id)
    assert stored is not None
    assert stored.report_path == prior_report
    assert Path(prior_report).exists()

    monkeypatch.setattr(service, "_build_case_detail_payload", original_detail)
    harness.processed.clear()
    await service.rerun_case(case.id, output_dir=tmp_path)
    resumed = runs_for(tmp_path, case.id)[2]
    assert resumed.requested_start_stage == CaseStageName.REPORT
    assert resumed.coverage_details["stageOutcomes"][0]["stage"] == "REPORT"
    assert resumed.status == InvestigationRunStatus.SUCCEEDED
    assert resumed.result_snapshot_id != prior_snapshot
    # The prior report file is never overwritten by the new run directory.
    assert Path(prior_report).exists()
    assert harness.processed == []


@pytest.mark.asyncio
async def test_missing_checkpoint_refuses_replay_without_creating_a_run(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    Harness(service, monkeypatch)
    session = _session(tmp_path)
    try:
        case = TopicCase(
            id="case-no-triage",
            query="No triage",
            slug="no-triage",
            status=CaseStatus.REVIEW_READY,
            current_stage=CaseStageName.INVESTIGATE,
            metadata_json={"bootstrap": {"confirmed_parties": []}},
        )
        session.add(case)
        session.commit()
    finally:
        session.close()

    with pytest.raises(ValueError, match="checkpoint"):
        await service.rerun_case(
            "case-no-triage",
            start_stage=CaseStageName.INVESTIGATE,
            intent="replay",
            output_dir=tmp_path,
        )
    assert runs_for(tmp_path, "case-no-triage") == []


@pytest.mark.asyncio
async def test_changed_article_body_is_reported_for_replay_and_refused_for_resume(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)
    case = await service.run_case(
        query="Stale body",
        output_dir=tmp_path,
        conflict="ukraine_war",
        max_articles=1,
        automation_mode="autonomous",
    )
    ids = article_ids_by_url(tmp_path, case.id)
    overwrite_article_body(
        tmp_path, case.id, ARTICLE_A["url"], "Rewritten body for article A."
    )

    harness.processed.clear()
    await service.rerun_case(
        case.id,
        start_stage=CaseStageName.INVESTIGATE,
        intent="replay",
        output_dir=tmp_path,
    )
    replay_run = runs_for(tmp_path, case.id)[1]
    scope = replay_run.coverage_details["articleScope"]
    assert scope["exactContent"] is False
    assert scope["plannedArticleIds"] == [ids[ARTICLE_A["url"]]]
    assert ids[ARTICLE_A["url"]] in scope["mismatchedArticleIds"]
    # Honest replay of the planned article identity, with the mismatch recorded.
    assert harness.processed == [ARTICLE_A["url"]]

    # A resume is not allowed to guess that the rewritten body is the same input.
    # Seed a failed INVESTIGATE attempt whose lineage still points at the original
    # TRIAGE checkpoint (the direct start resolves that committed checkpoint).
    harness.fail_process = True
    await service.run_case(
        query=case.query,
        case_id=case.id,
        output_dir=tmp_path,
        conflict="ukraine_war",
        start_stage=CaseStageName.INVESTIGATE,
        max_articles=1,
    )
    failed = runs_for(tmp_path, case.id)[2]
    assert failed.status == InvestigationRunStatus.FAILED
    with pytest.raises(ValueError, match="exact"):
        await service.rerun_case(case.id, output_dir=tmp_path)
    assert len(runs_for(tmp_path, case.id)) == 3


@pytest.mark.asyncio
async def test_recorded_empty_selection_never_falls_back_to_all_articles(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)
    case = await service.run_case(
        query="Recorded empty",
        output_dir=tmp_path,
        conflict="ukraine_war",
        max_articles=0,
        automation_mode="autonomous",
    )
    initial = runs_for(tmp_path, case.id)[0]
    assert selected_article_ids(tmp_path, initial.id) == []
    assert len(article_ids_by_url(tmp_path, case.id)) == 3

    harness.processed.clear()
    await service.rerun_case(
        case.id,
        start_stage=CaseStageName.INVESTIGATE,
        intent="replay",
        output_dir=tmp_path,
    )
    replay_run = runs_for(tmp_path, case.id)[1]
    assert replay_run.coverage_details["articleScope"]["selectedCount"] == 0
    assert replay_run.coverage_details["articleScope"]["selectedArticleIds"] == []
    assert harness.processed == []
    assert events_for(tmp_path, case.id) == []


@pytest.mark.asyncio
async def test_interrupted_run_resumes_at_the_interrupted_stage(monkeypatch, tmp_path):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)

    gate = asyncio.Event()
    started = asyncio.Event()
    original_investigate = service._stage_investigate

    async def gated_investigate(context):
        started.set()
        await gate.wait()
        await original_investigate(context)

    monkeypatch.setattr(service, "_stage_investigate", gated_investigate)
    task = asyncio.create_task(
        service.run_case(
            query="Interrupted resume",
            output_dir=tmp_path,
            conflict="ukraine_war",
            max_articles=1,
        )
    )
    await started.wait()

    session = _session(tmp_path)
    try:
        running = (
            session.execute(
                select(InvestigationRun).where(
                    InvestigationRun.status == InvestigationRunStatus.RUNNING
                )
            )
            .scalars()
            .one()
        )
        run_id = running.id
        case_id = running.case_id
    finally:
        session.close()

    service.interrupt_case(
        case_id, run_id=run_id, reason="operator interrupt", confirmed=True
    )
    gate.set()
    with pytest.raises(CaseWriterConflict):
        await task
    interrupted = runs_for(tmp_path, case_id)[0]
    assert interrupted.status == InvestigationRunStatus.INTERRUPTED
    recorded = selected_article_ids(tmp_path, run_id)
    assert len(recorded) == 1

    monkeypatch.setattr(service, "_stage_investigate", original_investigate)
    harness.processed.clear()
    await service.rerun_case(case_id, output_dir=tmp_path)
    resumed = runs_for(tmp_path, case_id)[1]
    assert resumed.parameter_snapshot["rerunIntent"] == "resume"
    assert resumed.requested_start_stage == CaseStageName.INVESTIGATE
    assert resumed.coverage_details["stageOutcomes"][0]["stage"] == "INVESTIGATE"
    assert harness.processed == [ARTICLE_A["url"]]
    # The interrupted invocation keeps its own terminal state and stage history.
    assert runs_for(tmp_path, case_id)[0].status == InvestigationRunStatus.INTERRUPTED


@pytest.mark.asyncio
async def test_resume_is_refused_while_another_writer_owns_the_case(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)
    harness.fail_process = True
    failed = await service.run_case(
        query="Owned resume",
        output_dir=tmp_path,
        conflict="ukraine_war",
        max_articles=1,
    )
    harness.restore()

    session = _session(tmp_path)
    token = new_writer_token()
    try:
        claim_case_ownership(session, failed.id, token=token, kind="review")
        session.commit()
    finally:
        session.close()

    with pytest.raises(CaseWriterConflict):
        await service.rerun_case(failed.id, output_dir=tmp_path)
    assert len(runs_for(tmp_path, failed.id)) == 1
    session = _session(tmp_path)
    try:
        assert read_case_owner(session, failed.id).is_owned
        release_case_ownership(session, failed.id, token)
        session.commit()
    finally:
        session.close()


@pytest.mark.asyncio
async def test_source_run_from_another_case_is_rejected(monkeypatch, tmp_path):
    service = make_service(tmp_path)
    Harness(service, monkeypatch)
    first = await service.run_case(
        query="First case", output_dir=tmp_path, conflict="ukraine_war", max_articles=1
    )
    second = await service.run_case(
        query="Second case", output_dir=tmp_path, conflict="ukraine_war", max_articles=1
    )
    second_run = runs_for(tmp_path, second.id)[0]
    with pytest.raises(ValueError, match="case"):
        await service.rerun_case(
            first.id,
            start_stage=CaseStageName.INVESTIGATE,
            intent="replay",
            source_run_id=second_run.id,
            output_dir=tmp_path,
        )
    assert len(runs_for(tmp_path, first.id)) == 1


def test_stage_order_starts_at_bootstrap():
    assert STAGE_ORDER[0] == CaseStageName.BOOTSTRAP
    assert InvestigationCoverage.COMPLETE_REQUESTED_SCOPE.value == (
        "complete_requested_scope"
    )


def install_cli(monkeypatch, tmp_path: Path, service) -> None:
    import src.cli.commands.cases as cases_mod

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(cases_mod, "build_case_service", lambda *a, **k: service)


def test_cli_resume_reports_effective_stage_and_scope(monkeypatch, tmp_path):
    from typer.testing import CliRunner

    from src.cli.main import app

    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)
    harness.fail_process = True
    failed = asyncio.run(
        service.run_case(
            query="CLI resume",
            output_dir=tmp_path,
            conflict="ukraine_war",
            max_articles=1,
        )
    )
    harness.restore()
    install_cli(monkeypatch, tmp_path, service)

    result = CliRunner().invoke(app, ["case", "rerun", failed.id, "--resume"])
    assert result.exit_code == 0, result.output
    assert "rerun complete" in result.output
    assert "Intent: resume" in result.output
    assert "effective: INVESTIGATE" in result.output
    assert "scope: 1" in result.output
    run = runs_for(tmp_path, failed.id)[1]
    assert run.parameter_snapshot["rerunIntent"] == "resume"
    assert harness.processed == [ARTICLE_A["url"]]


def test_cli_replay_requires_from_and_resume_refuses_terminal_success(
    monkeypatch, tmp_path
):
    from typer.testing import CliRunner

    from src.cli.main import app

    service = make_service(tmp_path)
    Harness(service, monkeypatch)
    case = asyncio.run(
        service.run_case(
            query="CLI choices",
            output_dir=tmp_path,
            conflict="ukraine_war",
            max_articles=1,
            automation_mode="autonomous",
        )
    )
    install_cli(monkeypatch, tmp_path, service)
    runner = CliRunner()

    missing_from = runner.invoke(app, ["case", "rerun", case.id, "--replay"])
    assert missing_from.exit_code == 1
    assert "explicit --from" in missing_from.output

    resume_success = runner.invoke(app, ["case", "rerun", case.id, "--resume"])
    assert resume_success.exit_code == 1
    assert "succeeded" in resume_success.output
    assert len(runs_for(tmp_path, case.id)) == 1

    # The documented default (no intent flag) stays an explicit recompute from
    # retrieve, and a downstream request records/announces the effective stage.
    recompute = runner.invoke(app, ["case", "rerun", case.id, "--from", "investigate"])
    assert recompute.exit_code == 0, recompute.output
    run = runs_for(tmp_path, case.id)[1]
    assert run.parameter_snapshot["rerunIntent"] == "recompute"
    assert run.parameter_snapshot["requestedStartStage"] == "INVESTIGATE"
    assert run.parameter_snapshot["effectiveStartStage"] == "TRIAGE"
    assert "requested: INVESTIGATE" in recompute.output
    assert "effective: TRIAGE" in recompute.output


@pytest.mark.asyncio
async def test_replay_reports_a_stale_triage_checkpoint_after_a_later_retrieval(
    monkeypatch, tmp_path
):
    service = make_service(tmp_path)
    harness = Harness(service, monkeypatch)
    case = await service.run_case(
        query="Stale checkpoint",
        output_dir=tmp_path,
        conflict="ukraine_war",
        max_articles=1,
        automation_mode="autonomous",
    )
    ids = article_ids_by_url(tmp_path, case.id)

    # A later retrieval (paused after RETRIEVE) is newer than the TRIAGE
    # checkpoint the replay will reuse.
    await service.run_case(
        query=case.query,
        case_id=case.id,
        output_dir=tmp_path,
        conflict="ukraine_war",
        start_stage=CaseStageName.RETRIEVE,
        max_articles=1,
        automation_mode="blocked",
    )
    assert runs_for(tmp_path, case.id)[1].status == InvestigationRunStatus.PAUSED

    harness.processed.clear()
    await service.rerun_case(
        case.id,
        start_stage=CaseStageName.INVESTIGATE,
        intent="replay",
        output_dir=tmp_path,
    )
    replayed = runs_for(tmp_path, case.id)[2]
    scope = replayed.coverage_details["articleScope"]
    assert scope["stale"] is True
    assert scope["exactContent"] is True
    assert scope["selectedArticleIds"] == [ids[ARTICLE_A["url"]]]
    assert harness.processed == [ARTICLE_A["url"]]
