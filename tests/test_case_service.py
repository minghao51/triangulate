"""Tests for topic case orchestration."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import select

from src.cases import TopicCaseService
from src.storage import (
    AgentOutput,
    CaseArticle,
    CaseStageName,
    CaseStageRun,
    CaseStatus,
    EvidenceArtifactLink,
    EvidenceItem,
    Event,
    FactAllegationType,
    IntakeItem,
    Narrative,
    OsintArtifact,
    Party,
    PartyInvestigation,
    Review,
    ReviewAnnotation,
    ReviewAuditEntry,
    ReviewStatus,
    WorkflowCheckpoint,
    TopicCase,
    VerificationStatus,
    Claim,
    EvaluationRun,
    StageStatus,
    init_database,
)


class FakePartyWorkflow:
    """Small async stub for the party workflow."""

    async def ainvoke(self, state):
        return {
            "parties": {
                "parties": [
                    {"canonical_name": "Alpha", "aliases": ["Alpha"]},
                    {"canonical_name": "Beta", "aliases": ["Beta"]},
                ]
            },
            "party_investigations": [
                {
                    "party_name": "Alpha",
                    "investigation": {"claims_supported": [0], "claims_contested": []},
                    "party_stance": {"overall_position": "Supports"},
                }
            ],
            "final_determinations": [
                {
                    "claim_text": "Claim routed through arbiter",
                    "verification_status": "CONTESTED",
                    "fact_allegation_classification": "FACT",
                    "reasoning": "Conflicting positions",
                    "party_positions": {"Alpha": "SUPPORTS", "Beta": "CONTESTS"},
                    "controversy_score": 0.8,
                }
            ],
            "event_summary": {
                "verification_distribution": {"CONTESTED": 1},
                "party_agreement_level": "LOW",
                "controversy_score": 0.8,
            },
        }


def make_service(tmp_path: Path) -> TopicCaseService:
    init_database(str(tmp_path / "triangulate.db"))
    taxonomy = tmp_path / "bias_taxonomy.toml"
    taxonomy.write_text(
        '\n'.join(
            [
                'version = "test"',
                'taxonomy_kind = "bias_review"',
                "",
                "[[dimensions]]",
                'id = "framing"',
                'label = "Framing"',
                'description = "desc"',
                'heuristics = ["h1"]',
                'mitigation_prompt = "m1"',
            ]
        ),
        encoding="utf-8",
    )
    service = TopicCaseService(
        {"ai": {"model": "test-model", "taxonomy_path": str(taxonomy)}},
        output_root=tmp_path,
    )
    service.party_workflow = FakePartyWorkflow()
    return service


@pytest.mark.asyncio
async def test_case_lifecycle_and_party_routing(monkeypatch, tmp_path):
    """Case pipeline persists stages, events, and report bundle."""
    service = make_service(tmp_path)

    async def fake_fetch(*args, **kwargs):
        return {
            "articles": [
                {
                    "url": "https://example.com/a",
                    "title": "Article A",
                    "source": "Example",
                    "published_at": "2026-03-08T12:00:00+00:00",
                    "content": "Alpha and Beta disagree.",
                    "relevance_score": 0.9,
                }
            ],
            "conflict": "ukraine_war",
            "queries_generated": ["alpha beta dispute"],
            "sources_used": ["Example"],
            "articles_fetched": 1,
            "articles_processed": 1,
        }

    async def fake_process(article):
        return {
            "id": "temporary",
            "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
            "title": article["title"],
            "summary": article["content"][:500],
            "verification_status": "CONTESTED",
            "claims": [
                {
                    "claim": "Alpha disputes Beta",
                    "who": ["Alpha", "Beta"],
                    "verification_status": "ALLEGED",
                }
            ],
            "narratives": [
                {
                    "cluster_id": "0",
                    "stance_summary": "Dispute narrative",
                    "claim_count": 1,
                }
            ],
            "parties": [
                {"canonical_name": "Alpha", "aliases": ["Alpha"]},
                {"canonical_name": "Beta", "aliases": ["Beta"]},
            ],
        }

    monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)
    monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)

    case = await service.run_case(query="Alpha Beta dispute", output_dir=tmp_path)

    assert case.status == CaseStatus.REVIEW_READY
    assert case.report_path is not None
    assert Path(case.report_path).exists()

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        stored_case = session.query(TopicCase).filter(TopicCase.id == case.id).first()
        assert stored_case is not None
        assert stored_case.article_count == 1
        assert stored_case.event_count == 1

        stage_runs = (
            session.query(CaseStageRun)
            .filter(CaseStageRun.case_id == case.id)
            .all()
        )
        assert len(stage_runs) == 6
        checkpoints = (
            session.query(WorkflowCheckpoint)
            .filter(WorkflowCheckpoint.case_id == case.id)
            .all()
        )
        outputs = (
            session.query(AgentOutput)
            .filter(AgentOutput.case_id == case.id)
            .all()
        )
        assert checkpoints
        assert outputs

        event = session.query(Event).filter(Event.case_id == case.id).first()
        assert event is not None
        assert event.verification_status.value == "CONTESTED"

        # The contested event is routed through the party workflow and its
        # arbitration outcome is persisted on the claim and investigation rows.
        arbitrated = session.execute(
            select(Claim).where(
                Claim.event_id == event.id,
                Claim.claim_text == "Claim routed through arbiter",
            )
        ).scalars().first()
        assert arbitrated is not None
        assert arbitrated.verification_status == VerificationStatus.CONTESTED
        assert arbitrated.fact_allegation_type == FactAllegationType.FACT
        assert arbitrated.arbiter_reasoning == "Conflicting positions"
        assert arbitrated.party_positions == {"Alpha": "SUPPORTS", "Beta": "CONTESTS"}
        assert arbitrated.controversy_score == 0.8

        investigation = session.execute(
            select(PartyInvestigation).where(
                PartyInvestigation.event_id == event.id,
                PartyInvestigation.party_name == "Alpha",
            )
        ).scalars().first()
        assert investigation is not None
        assert investigation.party_stance == "Supports"
        assert investigation.investigation_data == {
            "claims_supported": [0],
            "claims_contested": [],
        }

        review = session.query(Review).filter(Review.event_id == event.id).first()
        assert review is not None
        assert review.status == ReviewStatus.PENDING
    finally:
        session.close()


def test_review_annotations_and_audit_entries_persist(tmp_path):
    service = make_service(tmp_path)
    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        session.add(
            TopicCase(
                id="case-1",
                query="Annotated case",
                slug="annotated-case",
                status=CaseStatus.REVIEW_READY,
            )
        )
        session.commit()
    finally:
        session.close()

    annotation = service.add_review_annotation(
        "case-1",
        target_type="case",
        target_id="case-1",
        annotation_type="flag",
        content="Needs contradiction review.",
        author="analyst",
    )
    activity = service.get_case_review_activity("case-1")

    assert annotation["annotation_type"] == "flag"
    assert activity["annotations"][0]["content"] == "Needs contradiction review."
    assert activity["audit_entries"][0]["action_type"] == "annotation:flag"

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        assert (
            session.query(ReviewAnnotation)
            .filter(ReviewAnnotation.case_id == "case-1")
            .count()
            == 1
        )
        assert (
            session.query(ReviewAuditEntry)
            .filter(ReviewAuditEntry.case_id == "case-1")
            .count()
            == 1
        )
    finally:
        session.close()


def test_case_evaluation_and_monitoring_summary(tmp_path):
    service = make_service(tmp_path)
    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        case = TopicCase(
            id="case-1",
            query="Evaluation case",
            slug="evaluation-case",
            status=CaseStatus.REVIEW_READY,
            current_stage=CaseStageName.REPORT,
            open_review_items=2,
            metadata_json={
                "exception_queue": [
                    {
                        "id": "exc-1",
                        "type": "needs_more_sources",
                        "message": "Need more sources",
                        "status": "open",
                        "severity": "medium",
                        "recommended_action": "Investigate",
                    }
                ]
            },
        )
        session.add(case)
        session.add(
            Event(
                id="event-1",
                case_id="case-1",
                timestamp=datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
                title="Event",
                summary="Summary",
                verification_status=VerificationStatus.CONTESTED,
            )
        )
        session.add(
            Claim(
                id="claim-1",
                event_id="event-1",
                claim_text="Claim text",
                verification_status=VerificationStatus.CONTESTED,
                claim_signature="sig-1",
                support_count=1,
                oppose_count=1,
                source_diversity_count=2,
            )
        )
        session.add(
            EvidenceItem(
                id="evidence-1",
                case_id="case-1",
                event_id="event-1",
                evidence_type="article",
                source_type="rss",
                title="Evidence",
                verification_status="UNVERIFIED",
                requires_human_review=1,
            )
        )
        session.add(
            CaseStageRun(
                id="run-1",
                case_id="case-1",
                stage_name=CaseStageName.INVESTIGATE,
                status=StageStatus.COMPLETED,
                duration_ms=1200,
                retry_count=1,
                fallback_count=1,
            )
        )
        session.commit()
    finally:
        session.close()

    evaluation = service.evaluate_case("case-1")
    summary = service.get_case_evaluation_summary("case-1")
    monitoring = service.get_monitoring_summary()

    assert evaluation["status"] == "completed"
    assert evaluation["id"]
    assert evaluation["metrics"]["claims_total"] == 1
    assert evaluation["metrics"]["evidence_total"] == 1
    assert evaluation["metrics"]["open_exceptions"] == 1
    assert summary["latest"]["id"] == evaluation["id"]
    assert summary["latest"]["summary"] == evaluation["summary"]
    assert summary["latest"]["metrics"] == evaluation["metrics"]
    assert [item["id"] for item in summary["history"]] == [evaluation["id"]]
    # One open queue exception and two open review items are distinct counters.
    assert monitoring["review"]["open_exceptions"] == 1
    assert monitoring["review"]["backlog"] == 2
    assert monitoring["evaluation"]["recent_runs"] == 1
    assert monitoring["evaluation"]["avg_overall_score"] == evaluation["summary"]["overall_score"]

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        persisted = (
            session.query(EvaluationRun)
            .filter(EvaluationRun.case_id == "case-1")
            .all()
        )
        assert [run.id for run in persisted] == [evaluation["id"]]
        assert persisted[0].summary_json == evaluation["summary"]
        assert persisted[0].metrics_json == evaluation["metrics"]
    finally:
        session.close()


def test_ingest_osint_artifact_links_evidence(tmp_path):
    """OSINT imports should create a durable artifact and provenance-linked evidence."""
    service = make_service(tmp_path)

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    case = TopicCase(
        id="case-1",
        query="OSINT case",
        slug="osint-case",
        status=CaseStatus.REVIEW_READY,
    )
    session.add(case)
    session.commit()
    session.close()

    artifact_path = tmp_path / "artifact.json"
    artifact_path.write_text(
        '{"title":"SpiderFoot result","url":"https://example.com/osint","content":"Captured from OSINT"}',
        encoding="utf-8",
    )

    result = service.ingest_osint_artifact(
        tool="spiderfoot",
        file_path=artifact_path,
        case_id="case-1",
    )

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        artifact = session.query(OsintArtifact).filter(OsintArtifact.id == result["artifact_id"]).first()
        evidence = session.query(EvidenceItem).filter(EvidenceItem.id == result["evidence_id"]).first()
        link = (
            session.query(EvidenceArtifactLink)
            .filter(EvidenceArtifactLink.evidence_id == result["evidence_id"])
            .first()
        )
        assert artifact is not None
        assert artifact.tool == "spiderfoot"
        assert evidence is not None
        assert evidence.source_type == "osint"
        assert link is not None
    finally:
        session.close()


@pytest.mark.asyncio
async def test_monitor_cycle_deduplicates_articles(monkeypatch, tmp_path):
    """Repeated monitor runs update the case without duplicating URLs."""
    service = make_service(tmp_path)
    payload = {
        "articles": [
            {
                "url": "https://example.com/a",
                "title": "Article A",
                "source": "Example",
                "published_at": "2026-03-08T12:00:00+00:00",
                "content": "Alpha and Beta disagree.",
                "relevance_score": 0.9,
            }
        ],
        "conflict": "ukraine_war",
        "queries_generated": ["alpha beta dispute"],
        "sources_used": ["Example"],
        "articles_fetched": 1,
        "articles_processed": 1,
    }

    async def fake_fetch(*args, **kwargs):
        return payload

    async def fake_process(article):
        return {
            "id": "temporary",
            "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
            "title": article["title"],
            "summary": article["content"][:500],
            "verification_status": "PROBABLE",
            "claims": [{"claim": "Claim", "who": ["Alpha"], "verification_status": "PROBABLE"}],
            "narratives": [{"cluster_id": "0", "stance_summary": "Narrative", "claim_count": 1}],
            "parties": [{"canonical_name": "Alpha", "aliases": ["Alpha"]}],
        }

    monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)
    monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)

    first = await service.run_case(query="Alpha monitor", output_dir=tmp_path, monitor_mode=True)
    second = await service.run_case(query="Alpha monitor", output_dir=tmp_path, monitor_mode=True)

    assert first.id == second.id

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        articles = session.query(CaseArticle).filter(CaseArticle.case_id == first.id).all()
        assert len(articles) == 1
        assert articles[0].is_new == 0
        evidence = session.query(EvidenceItem).filter(EvidenceItem.case_id == first.id).all()
        assert len(evidence) == 1
    finally:
        session.close()


@pytest.mark.asyncio
async def test_case_run_allows_same_claim_text_across_multiple_events(monkeypatch, tmp_path):
    """Repeated claim text in different articles should not collide on claim IDs."""
    service = make_service(tmp_path)

    async def fake_fetch(*args, **kwargs):
        return {
            "articles": [
                {
                    "url": "https://example.com/a",
                    "title": "Article A",
                    "source": "Example",
                    "published_at": "2026-03-08T12:00:00+00:00",
                    "content": "Alpha repeated claim.",
                    "relevance_score": 0.9,
                },
                {
                    "url": "https://example.com/b",
                    "title": "Article B",
                    "source": "Example",
                    "published_at": "2026-03-08T13:00:00+00:00",
                    "content": "Alpha repeated claim again.",
                    "relevance_score": 0.8,
                },
            ],
            "conflict": "ukraine_war",
            "queries_generated": ["alpha repeated claim"],
            "sources_used": ["Example"],
            "articles_fetched": 2,
            "articles_processed": 2,
        }

    async def fake_process(article):
        return {
            "id": "temporary",
            "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
            "title": article["title"],
            "summary": article["content"][:500],
            "verification_status": "PROBABLE",
            "claims": [
                {
                    "claim": "Alpha repeated claim",
                    "who": ["Alpha"],
                    "verification_status": "PROBABLE",
                }
            ],
            "narratives": [
                {
                    "cluster_id": "0",
                    "stance_summary": "Narrative",
                    "claim_count": 1,
                }
            ],
            "parties": [{"canonical_name": "Alpha", "aliases": ["Alpha"]}],
        }

    monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)
    monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)

    case = await service.run_case(query="Alpha repeated claim", output_dir=tmp_path)

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        events = session.query(Event).filter(Event.case_id == case.id).all()
        assert len(events) == 2

        claims = (
            session.query(Claim)
            .join(Event, Claim.event_id == Event.id)
            .filter(Event.case_id == case.id)
            .all()
        )
        assert len(claims) == 2
    finally:
        session.close()


@pytest.mark.asyncio
async def test_case_details_returns_serialized_read_model(monkeypatch, tmp_path):
    """Case detail payload should be frontend-ready and include canonical exceptions."""
    service = make_service(tmp_path)

    async def fake_fetch(*args, **kwargs):
        return {
            "articles": [],
            "conflict": "ukraine_war",
            "queries_generated": ["alpha beta dispute"],
            "sources_used": [],
            "articles_fetched": 0,
            "articles_processed": 0,
            "fetch_exceptions": [
                {
                    "type": "source_fetch_failure",
                    "message": "Unsupported fetch strategy 'web'.",
                    "severity": "high",
                }
            ],
        }

    monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)

    case = await service.run_case(query="Serialized detail", output_dir=tmp_path, start_stage=CaseStageName.RETRIEVE)
    detail = service.get_case_details(case.id)

    assert detail is not None
    assert detail["case"]["id"] == case.id
    assert isinstance(detail["stage_runs"], list)
    assert detail["exceptions"][0]["type"] == "source_fetch_failure"
    assert detail["exceptions"][0]["severity"] == "high"


@pytest.mark.asyncio
async def test_case_details_include_non_numeric_cluster_ids(monkeypatch, tmp_path):
    """Case detail payload should include stored narratives regardless of cluster ID format."""
    service = make_service(tmp_path)

    async def fake_fetch(*args, **kwargs):
        return {
            "articles": [
                {
                    "url": "https://example.com/a",
                    "title": "Article A",
                    "source": "Example",
                    "published_at": "2026-03-08T12:00:00+00:00",
                    "content": "Alpha and Beta disagree.",
                    "relevance_score": 0.9,
                }
            ],
            "conflict": "ukraine_war",
            "queries_generated": ["alpha beta dispute"],
            "sources_used": ["Example"],
            "articles_fetched": 1,
            "articles_processed": 1,
        }

    async def fake_process(article):
        return {
            "id": "temporary",
            "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
            "title": article["title"],
            "summary": article["content"][:500],
            "verification_status": "PROBABLE",
            "claims": [{"claim": "Claim", "who": ["Alpha"], "verification_status": "PROBABLE"}],
            "narratives": [
                {
                    "cluster_id": "topic-12",
                    "stance_summary": "Narrative",
                    "claim_count": 1,
                }
            ],
            "parties": [{"canonical_name": "Alpha", "aliases": ["Alpha"]}],
        }

    monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)
    monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)

    case = await service.run_case(query="Narrative detail", output_dir=tmp_path)
    detail = service.get_case_details(case.id)

    assert detail is not None
    narratives = detail["narratives"]
    assert len(narratives) == 1
    assert narratives[0]["stance_summary"] == "Narrative"
    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        stored = session.query(Narrative).all()
        assert len(stored) == 1
        assert narratives[0]["cluster_id"] == stored[0].cluster_id
        assert "topic-12" in stored[0].cluster_id
    finally:
        session.close()


@pytest.mark.asyncio
async def test_rerun_from_retrieve_reuses_bootstrap_context(monkeypatch, tmp_path):
    """Later-stage reruns should preserve stored bootstrap inputs."""
    service = make_service(tmp_path)
    fetch_calls: list[dict[str, object]] = []

    async def fake_fetch(*args, **kwargs):
        fetch_calls.append(kwargs)
        return {
            "articles": [
                {
                    "url": "https://example.com/a",
                    "title": "Article A",
                    "source": "Example",
                    "published_at": "2026-03-08T12:00:00+00:00",
                    "content": "Alpha and Beta disagree.",
                    "relevance_score": 0.9,
                }
            ],
            "conflict": kwargs.get("conflict", "ukraine_war"),
            "queries_generated": ["alpha beta dispute"],
            "sources_used": ["Example"],
            "articles_fetched": 1,
            "articles_processed": 1,
        }

    async def fake_process(article):
        return {
            "id": "temporary",
            "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
            "title": article["title"],
            "summary": article["content"][:500],
            "verification_status": "PROBABLE",
            "claims": [{"claim": "Claim", "who": ["Alpha"], "verification_status": "PROBABLE"}],
            "narratives": [{"cluster_id": "0", "stance_summary": "Narrative", "claim_count": 1}],
            "parties": [{"canonical_name": "Alpha", "aliases": ["Alpha"]}],
        }

    monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)
    monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)

    case = await service.run_case(
        query="Bootstrap reuse",
        output_dir=tmp_path,
        conflict="ukraine_war",
        confirmed_parties=["Alpha"],
        manual_links=["https://manual.example/source"],
    )

    await service.rerun_case(case.id, start_stage=CaseStageName.RETRIEVE, output_dir=tmp_path)

    assert len(fetch_calls) == 2
    assert fetch_calls[1]["conflict"] == "ukraine_war"
    assert fetch_calls[1]["confirmed_parties"] == ["Alpha"]
    assert fetch_calls[1]["manual_links"] == ["https://manual.example/source"]


@pytest.mark.asyncio
async def test_monitor_rerun_keeps_total_event_count(monkeypatch, tmp_path):
    """Monitor reruns should not shrink persisted event counts when triage processes a subset."""
    service = make_service(tmp_path)

    async def fake_fetch(*args, **kwargs):
        return {
            "articles": [
                {
                    "url": "https://example.com/a",
                    "title": "Article A",
                    "source": "Example",
                    "published_at": "2026-03-08T12:00:00+00:00",
                    "content": "Alpha update A.",
                    "relevance_score": 0.9,
                },
                {
                    "url": "https://example.com/b",
                    "title": "Article B",
                    "source": "Example",
                    "published_at": "2026-03-08T13:00:00+00:00",
                    "content": "Alpha update B.",
                    "relevance_score": 0.8,
                },
            ],
            "conflict": "ukraine_war",
            "queries_generated": ["alpha update"],
            "sources_used": ["Example"],
            "articles_fetched": 2,
            "articles_processed": 2,
        }

    async def fake_process(article):
        return {
            "id": "temporary",
            "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
            "title": article["title"],
            "summary": article["content"][:500],
            "verification_status": "PROBABLE",
            "claims": [{"claim": article["title"], "who": ["Alpha"], "verification_status": "PROBABLE"}],
            "narratives": [{"cluster_id": article["title"], "stance_summary": "Narrative", "claim_count": 1}],
            "parties": [{"canonical_name": "Alpha", "aliases": ["Alpha"]}],
        }

    monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)
    monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)

    case = await service.run_case(query="Alpha monitor subset", output_dir=tmp_path)
    rerun = await service.run_case(
        query="Alpha monitor subset",
        output_dir=tmp_path,
        monitor_mode=True,
        max_articles=1,
        case_id=case.id,
    )

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        stored_case = session.query(TopicCase).filter(TopicCase.id == rerun.id).first()
        assert stored_case is not None
        assert stored_case.event_count == 2
    finally:
        session.close()


@pytest.mark.asyncio
async def test_case_details_keep_parties_when_reused_by_later_case(monkeypatch, tmp_path):
    """Case detail party lists should survive when a shared party is reused in another case."""
    service = make_service(tmp_path)

    async def fake_fetch(*args, **kwargs):
        query = kwargs["query"]
        slug = query.replace(" ", "-").lower()
        return {
            "articles": [
                {
                    "url": f"https://example.com/{slug}",
                    "title": query,
                    "source": "Example",
                    "published_at": "2026-03-08T12:00:00+00:00",
                    "content": f"{query} content.",
                    "relevance_score": 0.9,
                }
            ],
            "conflict": "ukraine_war",
            "queries_generated": [query],
            "sources_used": ["Example"],
            "articles_fetched": 1,
            "articles_processed": 1,
        }

    async def fake_process(article):
        return {
            "id": "temporary",
            "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
            "title": article["title"],
            "summary": article["content"][:500],
            "verification_status": "CONTESTED",
            "claims": [
                {
                    "claim": "Shared claim",
                    "who": ["Alpha", "Beta"],
                    "verification_status": "ALLEGED",
                }
            ],
            "narratives": [{"cluster_id": "0", "stance_summary": "Narrative", "claim_count": 1}],
            "parties": [
                {"canonical_name": "Alpha", "aliases": ["Alpha"]},
                {"canonical_name": "Beta", "aliases": ["Beta"]},
            ],
        }

    monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)
    monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)

    first = await service.run_case(query="First party case", output_dir=tmp_path)
    await service.run_case(query="Second party case", output_dir=tmp_path)

    detail = service.get_case_details(first.id)

    assert detail is not None
    assert [party["canonical_name"] for party in detail["parties"]] == ["Alpha", "Beta"]


def test_review_case_transitions(tmp_path):
    """Case review updates the case and underlying event reviews."""
    service = make_service(tmp_path)
    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        case = TopicCase(
            id="case-1",
            query="Test",
            slug="test",
            status=CaseStatus.REVIEW_READY,
        )
        event = Event(
            id="event-1",
            case_id="case-1",
            timestamp=datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
            title="Event",
            summary="Summary",
            verification_status=VerificationStatus.PROBABLE,
        )
        review = Review(id="review-1", event_id="event-1", status=ReviewStatus.PENDING)
        session.add(case)
        session.add(event)
        session.add(review)
        session.commit()
    finally:
        session.close()

    reviewed = service.review_case("case-1", "approve", "Ship it")
    assert reviewed.status == CaseStatus.APPROVED

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        review = session.query(Review).filter(Review.id == "review-1").first()
        assert review is not None
        assert review.status == ReviewStatus.APPROVED
    finally:
        session.close()


@pytest.mark.asyncio
async def test_blocked_automation_stops_after_each_stage(monkeypatch, tmp_path):
    service = make_service(tmp_path)

    async def fake_fetch(*args, **kwargs):
        return {
            "articles": [],
            "conflict": "ukraine_war",
            "queries_generated": [],
            "sources_used": [],
            "articles_fetched": 0,
            "articles_processed": 0,
        }

    monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)

    case = await service.run_case(
        query="Blocked automation",
        output_dir=tmp_path,
        conflict="ukraine_war",
        confirmed_parties=["Alpha"],
        automation_mode="blocked",
    )

    assert case.status == CaseStatus.REVIEW_READY
    assert case.current_stage == CaseStageName.BOOTSTRAP

    rerun = await service.rerun_case(case.id, output_dir=tmp_path)
    assert rerun.status == CaseStatus.REVIEW_READY
    assert rerun.current_stage == CaseStageName.RETRIEVE

    # Safe automation also pauses after bootstrap while open exceptions remain.
    safe_case = await service.run_case(
        query="Needs manual gate",
        output_dir=tmp_path,
        conflict="ukraine_war",
        automation_mode="safe",
    )
    assert safe_case.status == CaseStatus.REVIEW_READY
    assert safe_case.current_stage == CaseStageName.BOOTSTRAP
    assert safe_case.metadata_json["manual_gate"]["stage"] == "BOOTSTRAP"


def test_update_exception_status_marks_exception_resolved(tmp_path):
    service = make_service(tmp_path)
    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        case = TopicCase(
            id="case-1",
            query="Test",
            slug="test",
            status=CaseStatus.REVIEW_READY,
            metadata_json={
                "exception_queue": [
                    {
                        "id": "exc-1",
                        "type": "needs_more_sources",
                        "severity": "high",
                        "status": "open",
                        "message": "Need more sources",
                    }
                ]
            },
        )
        session.add(case)
        session.commit()
    finally:
        session.close()

    updated = service.update_exception_status("case-1", "exc-1", action="resolve")
    assert updated.metadata_json["exception_queue"][0]["status"] == "resolved"


@pytest.mark.asyncio
async def test_case_persists_bootstrap_confirmed_party_provenance(monkeypatch, tmp_path):
    service = make_service(tmp_path)

    async def fake_fetch(*args, **kwargs):
        return {
            "articles": [
                {
                    "url": "https://example.com/a",
                    "title": "Article A",
                    "source": "Example",
                    "published_at": "2026-03-08T12:00:00+00:00",
                    "content": "Alpha update",
                    "relevance_score": 0.9,
                }
            ],
            "conflict": "ukraine_war",
            "queries_generated": ["alpha"],
            "sources_used": ["Example"],
            "articles_fetched": 1,
            "articles_processed": 1,
        }

    async def fake_process(article):
        return {
            "id": "temporary",
            "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
            "title": article["title"],
            "summary": article["content"],
            "verification_status": "PROBABLE",
            "claims": [
                {"claim": "Alpha happened", "who": ["Alpha"], "verification_status": "PROBABLE"}
            ],
            "narratives": [{"cluster_id": "0", "stance_summary": "Narrative", "claim_count": 1}],
            "parties": [{"canonical_name": "Alpha", "aliases": ["Alpha"]}],
        }

    monkeypatch.setattr(service.topic_fetcher, "fetch_articles_by_topic", fake_fetch)
    monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)

    case = await service.run_case(
        query="Alpha confirmed",
        output_dir=tmp_path,
        conflict="ukraine_war",
        confirmed_parties=["Alpha"],
        automation_mode="autonomous",
    )

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        party = session.query(Party).filter(Party.canonical_name == "Alpha").first()
        assert party is not None
        assert party.is_bootstrap_confirmed == 1
    finally:
        session.close()

    detail = service.get_case_details(case.id)
    assert detail is not None
    assert detail["parties"][0]["is_bootstrap_confirmed"] is True


def test_ingest_articles_persists_to_durable_intake_queue(tmp_path):
    service = make_service(tmp_path)

    queued = service.ingest_articles(
        [
            {
                "url": "https://example.com/a",
                "title": "Article A",
                "source_name": "Example",
                "content": "Alpha update",
                "source_type": "rss",
            }
        ],
        capture_type="source_ingest",
    )

    assert len(queued) == 1

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        stored = session.query(IntakeItem).all()
        assert len(stored) == 1
        assert stored[0].intake_status == "PENDING"
        assert stored[0].title == "Article A"
    finally:
        session.close()


@pytest.mark.asyncio
async def test_process_intake_queue_can_attach_saved_capture_to_case(monkeypatch, tmp_path):
    service = make_service(tmp_path)

    case = TopicCase(
        id="case-1",
        query="Example topic",
        slug="example-topic",
        status=CaseStatus.PROCESSING,
        metadata_json={"bootstrap": {"confirmed_parties": ["Alpha"]}},
    )
    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        session.add(case)
        session.commit()
    finally:
        session.close()

    async def fake_process(article):
        return {
            "id": "event-1",
            "timestamp": datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
            "title": article["title"],
            "summary": article["content"][:500],
            "verification_status": "PROBABLE",
            "claims": [
                {
                    "claim": "Alpha happened",
                    "who": ["Alpha"],
                    "verification_status": "PROBABLE",
                }
            ],
            "narratives": [
                {"cluster_id": "0", "stance_summary": "Narrative", "claim_count": 1}
            ],
            "parties": [{"canonical_name": "Alpha", "aliases": ["Alpha"]}],
        }

    monkeypatch.setattr(service.ai_workflow, "process_article", fake_process)
    queued = service.ingest_articles(
        [
            {
                "url": "https://example.com/manual",
                "title": "Manual capture",
                "source_name": "Manual",
                "content": "Alpha happened",
                "source_type": "manual",
            }
        ],
        capture_type="manual_url",
        case_id="case-1",
    )
    summary = await service.process_intake_queue(intake_ids=[queued[0].id])
    assert summary["processed"] == 1

    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        stored_intake = session.query(IntakeItem).filter(IntakeItem.id == queued[0].id).first()
        assert stored_intake is not None
        assert stored_intake.intake_status == "PROCESSED"
        assert session.query(Event).filter(Event.case_id == "case-1").count() == 1
        assert session.query(CaseArticle).filter(CaseArticle.case_id == "case-1").count() == 1
    finally:
        session.close()

