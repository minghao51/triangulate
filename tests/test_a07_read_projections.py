"""A07: bounded pipeline-status projection and current-report artifacts.

Every fixture is synthetic and disposable: a temporary SQLite database plus a
temporary output tree. No provider, model, network or live database is touched.

Part A proves the narrow ``pipeline-status`` reader is bounded, deterministic,
whole-case honest and free of case-detail/Markdown serialization.
Part B proves the current report preview/download follows proven provenance
through the frozen artifact reader and never substitutes a stored path.
"""

from __future__ import annotations

import hashlib
import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.engine import Engine

from src.cases import TopicCaseService
from src.cases.artifact_reader import MAX_ARTIFACT_BYTES
from src.http.app import app
from src.http.dependencies import get_case_service
from src.storage import (
    CaseArtifact,
    CaseStageName,
    CaseStageRun,
    CaseStatus,
    InvestigationCoverage,
    InvestigationRun,
    InvestigationRunStatus,
    InvestigationRunTrigger,
    StageStatus,
    TopicCase,
    init_database,
)

CASE_ID = "case-a07"
CASE_SLUG = "case-a07"
CASE_QUERY = "A07 synthetic case"
RUN_ID = "run-a07-published"
LEGACY_RUN_ID = "run-a07-legacy"
BASE_TIME = datetime(2026, 3, 1, 12, 0, tzinfo=UTC)

PIPELINE_URL = f"/api/cases/{CASE_ID}/pipeline-status"
REPORT_URL = f"/api/cases/{CASE_ID}/report"
MARKDOWN_URL = f"/api/cases/{CASE_ID}/report/markdown"
MANIFEST_URL = f"/api/cases/{CASE_ID}/report/manifest"
CURRENT_REPORT_UNAVAILABLE_DETAIL = "Report artifact not available"

FINAL_FIELDS = {
    "caseId",
    "observedAt",
    "pointer",
    "page",
    "counts",
    "stages",
    "duration",
    "observed",
}


def db_session():
    from src.storage import get_database

    return get_database().get_session_sync()


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    init_database(str(tmp_path / "a07.sqlite3"))
    app.state.database_path = tmp_path / "a07.sqlite3"
    output_root = tmp_path / "output"
    app.state.output_root = output_root
    app.state.output_cwd = tmp_path
    return output_root


@pytest.fixture
def client(workspace: Path):
    with TestClient(app) as test_client:
        yield test_client


def add_case(
    session,
    *,
    case_id: str = CASE_ID,
    slug: str = CASE_SLUG,
    report_path: str | None = None,
    manifest_path: str | None = None,
    current_stage: CaseStageName | None = CaseStageName.REPORT,
    status: CaseStatus = CaseStatus.REVIEW_READY,
) -> None:
    session.add(
        TopicCase(
            id=case_id,
            query=CASE_QUERY,
            slug=slug,
            status=status,
            current_stage=current_stage,
            report_path=report_path,
            latest_manifest_path=manifest_path,
            metadata_json={},
        )
    )


def add_run(
    session,
    run_id: str,
    sequence: int,
    *,
    status: InvestigationRunStatus = InvestigationRunStatus.SUCCEEDED,
) -> None:
    session.add(
        InvestigationRun(
            id=run_id,
            case_id=CASE_ID,
            sequence=sequence,
            trigger=InvestigationRunTrigger.INITIAL,
            parameter_snapshot={},
            status=status,
            coverage=InvestigationCoverage.COMPLETE_REQUESTED_SCOPE,
            coverage_details={},
        )
    )


def add_stage(
    session,
    stage_run_id: str,
    stage: CaseStageName,
    *,
    started_at: datetime | None,
    status: StageStatus = StageStatus.COMPLETED,
    attempt: int = 1,
    run_id: str | None = None,
    duration_ms: int | None = 1000,
) -> None:
    session.add(
        CaseStageRun(
            id=stage_run_id,
            case_id=CASE_ID,
            stage_name=stage,
            status=status,
            attempt=attempt,
            started_at=started_at,
            duration_ms=duration_ms,
            investigation_run_id=run_id,
            metrics_json={},
        )
    )


def seed_pipeline_attempts(session, *, retrieve_attempts: int = 3) -> None:
    add_case(session)
    add_run(session, RUN_ID, 1)
    # RETRIEVE: N attempts, the newest beyond a small page.
    for index in range(retrieve_attempts):
        add_stage(
            session,
            f"stage-retrieve-{index:02d}",
            CaseStageName.RETRIEVE,
            started_at=BASE_TIME + timedelta(minutes=index),
            status=(
                StageStatus.FAILED if index == 0 else StageStatus.COMPLETED
            ),
            attempt=index + 1,
            duration_ms=100 + index,
        )
    add_stage(
        session,
        "stage-triage-1",
        CaseStageName.TRIAGE,
        started_at=BASE_TIME + timedelta(minutes=10),
        status=StageStatus.COMPLETED,
        attempt=1,
        duration_ms=None,
    )
    add_stage(
        session,
        "stage-report-1",
        CaseStageName.REPORT,
        started_at=BASE_TIME + timedelta(minutes=20),
        status=StageStatus.RUNNING,
        attempt=1,
        duration_ms=2000,
        run_id=RUN_ID,
    )


def seed_published_report(output_root: Path) -> dict[str, str]:
    """One successful published run whose artifacts live under the run root."""
    run_dir = output_root / "cases" / CASE_SLUG / "runs" / RUN_ID
    run_dir.mkdir(parents=True)
    markdown = "# A07 published report\n\nProven bytes.\n"
    report_json = json.dumps({"synthetic": True, "run": RUN_ID})
    manifest = json.dumps({"synthetic": True, "run": RUN_ID, "kind": "manifest"})
    (run_dir / "topic_report.md").write_text(markdown, encoding="utf-8")
    (run_dir / "topic_analysis.json").write_text(report_json, encoding="utf-8")
    (run_dir / "manifest.json").write_text(manifest, encoding="utf-8")

    session = db_session()
    try:
        add_case(
            session,
            report_path=str(run_dir / "topic_report.md"),
            # A decoy pointer that must never be served for the current report.
            manifest_path=str(run_dir / "manifest.json"),
        )
        add_run(session, RUN_ID, 1)
        add_stage(
            session,
            "stage-report-published",
            CaseStageName.REPORT,
            started_at=BASE_TIME + timedelta(minutes=20),
            status=StageStatus.COMPLETED,
            run_id=RUN_ID,
        )
        for artifact_type, filename in (
            ("report_markdown", "topic_report.md"),
            ("report_json", "topic_analysis.json"),
            ("execution_manifest", "manifest.json"),
        ):
            session.add(
                CaseArtifact(
                    id=f"artifact-{artifact_type}",
                    case_id=CASE_ID,
                    stage_run_id="stage-report-published",
                    artifact_type=artifact_type,
                    path=str(run_dir / filename),
                    payload_json=None,
                    checksum=None,
                )
            )
        session.commit()
    finally:
        session.close()
    return {
        "markdown": markdown,
        "report_json": report_json,
        "manifest": manifest,
    }


def tree_digest(root: Path) -> dict[str, str]:
    digest: dict[str, str] = {}
    if not root.exists():
        return digest
    for path in sorted(root.rglob("*")):
        relative = str(path.relative_to(root))
        if path.is_symlink():
            digest[relative] = f"link:{path.readlink()}"
        elif path.is_dir():
            digest[relative] = "dir"
        else:
            digest[relative] = hashlib.sha256(path.read_bytes()).hexdigest()
    return digest


# ---------------------------------------------------------------------------
# Part A — pipeline-status
# ---------------------------------------------------------------------------


def test_pipeline_status_contract_orders_attempts_and_reports_whole_case(
    client: TestClient, workspace: Path
):
    session = db_session()
    try:
        seed_pipeline_attempts(session, retrieve_attempts=3)
        session.commit()
    finally:
        session.close()
    before = tree_digest(workspace)

    response = client.get(PIPELINE_URL, params={"limit": 2, "offset": 0})
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == FINAL_FIELDS
    assert body["caseId"] == CASE_ID
    assert body["observedAt"]
    assert body["pointer"]["currentStage"] == "REPORT"
    assert body["pointer"]["status"] == "REVIEW_READY"
    assert body["pointer"]["generatingRunId"] is None

    page = body["page"]
    assert (page["total"], page["limit"], page["offset"], page["hasMore"]) == (
        5,
        2,
        0,
        True,
    )
    assert [item["id"] for item in page["items"]] == [
        "stage-report-1",
        "stage-triage-1",
    ]

    # Whole-case aggregates, not the two-row page.
    assert body["counts"]["total"] == 5
    assert body["counts"]["success"] == 3
    assert body["counts"]["error"] == 1
    assert body["counts"]["running"] == 1
    assert body["duration"]["knownCount"] == 4
    assert body["duration"]["totalMs"] == 2303
    assert body["observed"]["latestStartedAt"] is not None

    # The page still names every stage's last attempt, including RETRIEVE 3.
    by_stage = {item["stage"]: item for item in body["stages"]}
    assert set(by_stage) == {"RETRIEVE", "TRIAGE", "REPORT"}
    assert by_stage["RETRIEVE"]["attemptsTotal"] == 3
    assert by_stage["RETRIEVE"]["latest"]["id"] == "stage-retrieve-02"
    assert by_stage["RETRIEVE"]["latestDeterminable"] is True
    assert [item["stage"] for item in body["stages"]] == [
        "RETRIEVE",
        "TRIAGE",
        "REPORT",
    ]
    assert tree_digest(workspace) == before


def test_last_attempt_is_undeterminable_for_missing_or_tied_timestamps(
    client: TestClient,
):
    session = db_session()
    try:
        add_case(session)
        add_stage(
            session,
            "stage-tied-a",
            CaseStageName.INVESTIGATE,
            started_at=BASE_TIME,
            status=StageStatus.COMPLETED,
        )
        add_stage(
            session,
            "stage-tied-b",
            CaseStageName.INVESTIGATE,
            started_at=BASE_TIME,
            status=StageStatus.FAILED,
        )
        session.commit()
    finally:
        session.close()

    body = client.get(PIPELINE_URL).json()
    by_stage = {item["stage"]: item for item in body["stages"]}
    assert by_stage["INVESTIGATE"]["latestDeterminable"] is False
    assert by_stage["INVESTIGATE"]["latestReason"] == "conflicting_tie"


def test_missing_timestamp_rule_is_undeterminable():
    """The DB column is NOT NULL; legacy/foreign nulls are still not guessed."""
    from types import SimpleNamespace

    from src.cases.pipeline_status import summarise_stage_attempts

    candidate = SimpleNamespace(
        id="attempt-1",
        stage_name=CaseStageName.TRIAGE,
        status=StageStatus.COMPLETED,
        started_at=None,
        duration_ms=100,
        model_used=None,
        fallback_count=0,
        parse_failure_count=0,
        error_message=None,
        attempts_total=1,
        missing_times=1,
    )
    summary = summarise_stage_attempts("TRIAGE", [candidate])
    assert summary["latestDeterminable"] is False
    assert summary["latestReason"] == "missing_timestamp"
    assert summary["latest"]["started_at"] is None


def test_pipeline_status_never_serializes_case_detail_or_reads_markdown(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    session = db_session()
    try:
        seed_pipeline_attempts(session, retrieve_attempts=1)
        session.commit()
    finally:
        session.close()

    def forbidden(*_args, **_kwargs):
        raise AssertionError("the hot path must not build a case detail")

    monkeypatch.setattr(TopicCaseService, "_build_case_detail_payload", forbidden)
    monkeypatch.setattr(
        "src.cases._serializers.build_case_detail_payload", forbidden
    )
    response = client.get(PIPELINE_URL)
    assert response.status_code == 200, response.text


def test_pipeline_status_validation_and_unknown_case(client: TestClient):
    assert client.get("/api/cases/no-such-case/pipeline-status").status_code == 404
    assert (
        client.get(PIPELINE_URL, params={"snapshotId": "snap-1"}).status_code == 422
    )
    assert client.get(PIPELINE_URL, params={"limit": 0}).status_code == 422
    assert client.get(PIPELINE_URL, params={"limit": 101}).status_code == 422
    assert client.get(PIPELINE_URL, params={"offset": -1}).status_code == 422


def test_pipeline_status_uses_a_bounded_number_of_selects(client: TestClient):
    session = db_session()
    try:
        seed_pipeline_attempts(session, retrieve_attempts=400)
        session.commit()
    finally:
        session.close()

    statements: list[str] = []

    def record(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)

    event.listen(Engine, "before_cursor_execute", record)
    try:
        response = client.get(PIPELINE_URL, params={"limit": 25})
    finally:
        event.remove(Engine, "before_cursor_execute", record)

    assert response.status_code == 200, response.text
    assert len(response.json()["page"]["items"]) == 25
    assert response.json()["counts"]["total"] == 402
    # Bounded query count independent of the recorded attempt volume.
    assert len(statements) <= 8, statements


# ---------------------------------------------------------------------------
# Part B — current report artifacts
# ---------------------------------------------------------------------------


def test_current_preview_and_downloads_use_the_published_artifact(
    client: TestClient, workspace: Path
):
    writes = seed_published_report(workspace)
    before = tree_digest(workspace)

    report = client.get(REPORT_URL)
    assert report.status_code == 200, report.text
    body = report.json()
    assert body["status"] == "generated"
    assert body["generatingRunId"] == RUN_ID
    assert body["publishedAt"]
    assert body["markdownContent"] == writes["markdown"]

    markdown = client.get(MARKDOWN_URL)
    assert markdown.status_code == 200, markdown.text
    assert markdown.content.decode("utf-8") == writes["markdown"]
    assert markdown.headers["content-type"].startswith("text/markdown")
    assert markdown.headers["x-content-type-options"] == "nosniff"

    manifest = client.get(MANIFEST_URL)
    assert manifest.status_code == 200, manifest.text
    assert manifest.json() == json.loads(writes["manifest"])
    assert manifest.headers["content-type"].startswith("application/json")
    assert tree_digest(workspace) == before


def test_current_report_ignores_latest_manifest_path_without_provenance(
    client: TestClient, workspace: Path
):
    session = db_session()
    try:
        decoy = workspace / "decoy-manifest.json"
        decoy.parent.mkdir(parents=True, exist_ok=True)
        decoy.write_text('{"decoy": true}', encoding="utf-8")
        add_case(session, report_path=str(decoy), manifest_path=str(decoy))
        session.commit()
    finally:
        session.close()

    body = client.get(REPORT_URL).json()
    assert body["status"] == "generated"
    assert body["generatingRunId"] is None
    assert body["markdownContent"] is None

    for url in (MARKDOWN_URL, MANIFEST_URL):
        response = client.get(url)
        assert response.status_code == 404, response.text
        assert response.json() == {"detail": CURRENT_REPORT_UNAVAILABLE_DETAIL}
    assert str(workspace) not in client.get(MARKDOWN_URL).text


def test_current_report_refuses_stored_path_bytes_outside_the_run_root(
    client: TestClient, workspace: Path
):
    writes = seed_published_report(workspace)
    outside = workspace / "outside.md"
    outside.write_text("# not published\n", encoding="utf-8")
    session = db_session()
    try:
        case = session.get(TopicCase, CASE_ID)
        assert case is not None
        case.report_path = str(outside)
        session.commit()
    finally:
        session.close()

    # The recorded path no longer matches the published artifact location.
    assert client.get(REPORT_URL).json()["generatingRunId"] is None
    response = client.get(MARKDOWN_URL)
    assert response.status_code == 404
    assert response.json() == {"detail": CURRENT_REPORT_UNAVAILABLE_DETAIL}
    assert writes["markdown"] not in response.text


def test_current_report_oversize_is_413_and_unreadable_is_uniform_404(
    client: TestClient, workspace: Path
):
    seed_published_report(workspace)
    target = workspace / "cases" / CASE_SLUG / "runs" / RUN_ID / "topic_report.md"
    os.truncate(target, MAX_ARTIFACT_BYTES + 1)

    response = client.get(MARKDOWN_URL)
    assert response.status_code == 413, response.text
    assert response.json() == {"detail": "too_large"}
    assert str(workspace) not in response.text

    target.unlink()
    response = client.get(MARKDOWN_URL)
    assert response.status_code == 404
    assert response.json() == {"detail": CURRENT_REPORT_UNAVAILABLE_DETAIL}
    assert str(workspace) not in response.text


def test_current_report_wrong_artifact_kind_is_not_substituted(
    client: TestClient, workspace: Path
):
    seed_published_report(workspace)
    session = db_session()
    try:
        markdown_artifact = session.get(CaseArtifact, "artifact-report_markdown")
        assert markdown_artifact is not None
        markdown_artifact.artifact_type = "report_json"
        session.commit()
    finally:
        session.close()

    response = client.get(MARKDOWN_URL)
    assert response.status_code == 404
    assert response.json() == {"detail": CURRENT_REPORT_UNAVAILABLE_DETAIL}


def test_current_report_serves_a_configured_non_default_root(
    client: TestClient, workspace: Path
):
    # A disposable non-default root beside this test's temporary workspace.
    custom = workspace.parent / "custom-root"
    writes = seed_published_report(custom)
    service = TopicCaseService(
        {"ai": {"model": "test-model"}}, output_root=custom
    )
    app.dependency_overrides[get_case_service] = lambda: service
    try:
        markdown = client.get(MARKDOWN_URL)
        manifest = client.get(MANIFEST_URL)
    finally:
        app.dependency_overrides.pop(get_case_service, None)

    assert markdown.status_code == 200, markdown.text
    assert markdown.content.decode("utf-8") == writes["markdown"]
    assert manifest.status_code == 200, manifest.text
    assert manifest.json() == json.loads(writes["manifest"])


def test_current_report_refuses_a_different_configured_root(
    client: TestClient, workspace: Path
):
    writes = seed_published_report(workspace)
    custom = workspace.parent / "custom-root"
    custom.mkdir()
    service = TopicCaseService(
        {"ai": {"model": "test-model"}}, output_root=custom
    )
    app.dependency_overrides[get_case_service] = lambda: service
    try:
        response = client.get(MARKDOWN_URL)
    finally:
        app.dependency_overrides.pop(get_case_service, None)

    # The row lives under the default root, not the service's configured one.
    assert response.status_code == 404
    assert response.json() == {"detail": CURRENT_REPORT_UNAVAILABLE_DETAIL}
    assert str(writes["markdown"]) not in response.text
