"""A01: one-shot pipeline exit codes, monitor isolation and machine summaries.

Every test runs the real CLI through Typer's runner against a disposable database
in ``tmp_path`` (the checkout database is guarded by ``tests/conftest.py``). The
fetcher, article workflow and party workflow are deterministic in-process stubs,
so no model/provider/feed call is made.
"""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from pathlib import Path

import pytest
import yaml
from sqlalchemy import select

import src.cli.commands.cases as cases_mod
import src.cli.commands.pipeline as pipeline_mod
from src.cases._support import _utcnow
from src.cli.main import app
from src.storage import (
    InvestigationCoverage,
    InvestigationRun,
    InvestigationRunStatus,
    TopicCase,
    CaseWriterConflict,
    get_database,
    init_database,
)
from tests.test_r01_investigation_runs import (
    ARTICLE,
    fetch_payload,
    make_service,
)
from typer.testing import CliRunner

RUNNER = CliRunner()
JSON_KEYS = {
    "command",
    "counts",
    "error",
    "exitCode",
    "outcome",
    "requestedTopics",
    "topics",
}
TOPIC_KEYS = {"caseId", "error", "index", "outcome", "query", "runId", "runStatus"}
COUNT_KEYS = {"topics", "succeeded", "paused", "failed", "interrupted"}


def process_payload(article: dict) -> dict:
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
            {"cluster_id": "0", "stance_summary": "Dispute narrative", "claim_count": 1}
        ],
        "parties": [
            {"canonical_name": "Alpha", "aliases": ["Alpha"]},
            {"canonical_name": "Beta", "aliases": ["Beta"]},
        ],
    }


def make_cycle_service(
    tmp_path: Path,
    *,
    fail_query: str | None = None,
    dispatch_boom_query: str | None = None,
    conflict_query: str | None = None,
):
    """A real service whose failures are keyed per configured topic query."""
    service = make_service(tmp_path)
    state: dict[str, str | None] = {"query": None}

    async def fake_fetch(*args, **kwargs):
        state["query"] = kwargs.get("query")
        return fetch_payload(articles=[dict(ARTICLE)])

    async def fake_process(article):
        if fail_query is not None and state["query"] == fail_query:
            raise RuntimeError("investigation boom")
        return process_payload(article)

    service.topic_fetcher.fetch_articles_by_topic = fake_fetch
    service.ai_workflow.process_article = fake_process

    if dispatch_boom_query is not None or conflict_query is not None:
        original = service._get_or_create_case

        def guarded(session, *, query, **kwargs):
            if query == dispatch_boom_query:
                raise RuntimeError("dispatch boom before any run row exists")
            if query == conflict_query:
                raise CaseWriterConflict(
                    query, operation="run_claim", reason="case is owned by another writer"
                )
            return original(session, query=query, **kwargs)

        service._get_or_create_case = guarded
    return service


def install_cli(monkeypatch, tmp_path: Path, service) -> None:
    monkeypatch.chdir(tmp_path)
    write_runtime_config(tmp_path)
    monkeypatch.setattr(pipeline_mod, "build_case_service", lambda *a, **k: service)


def write_runtime_config(tmp_path: Path, contents: str | None = None) -> Path:
    """A minimal valid runtime config, or the caller's override."""
    path = tmp_path / "config.toml"
    path.write_text(
        contents if contents is not None else '[ai]\nmodel = "test-model"\n',
        encoding="utf-8",
    )
    return path


def database_files(tmp_path: Path) -> list[Path]:
    return sorted(tmp_path.glob("*.db"))


def write_topics(tmp_path: Path, topics: list[dict] | None) -> None:
    path = tmp_path / "topics.yaml"
    path.write_text(yaml.safe_dump({"topics": topics}), encoding="utf-8")


def topic(query: str, *, mode: str = "autonomous") -> dict:
    return {"query": query, "conflict": "ukraine_war", "automation_mode": mode}


def all_runs(tmp_path: Path) -> list[dict]:
    """Persisted grouped runs joined to their case, in insertion order."""
    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        cases = {
            case.id: case.query
            for case in session.execute(select(TopicCase)).scalars().all()
        }
        rows = (
            session.execute(select(InvestigationRun).order_by(InvestigationRun.started_at))
            .scalars()
            .all()
        )
        return [
            {
                "query": cases.get(run.case_id),
                "run_id": run.id,
                "case_id": run.case_id,
                "sequence": run.sequence,
                "status": run.status,
                "coverage": run.coverage,
                "error": dict(run.error_json or {}),
            }
            for run in rows
        ]
    finally:
        session.close()


def case_count(tmp_path: Path) -> int:
    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        return len(session.execute(select(TopicCase)).scalars().all())
    finally:
        session.close()


def json_payload(result) -> dict:
    payload = json.loads(result.stdout)
    assert set(payload) == JSON_KEYS
    assert set(payload["counts"]) == COUNT_KEYS
    for entry in payload["topics"]:
        assert set(entry) == TOPIC_KEYS
    return payload


def force_interrupted(service, monkeypatch):
    """Simulate the explicit interrupt writer's terminal record for a run.

    The real invocation completes, then its grouped run is marked interrupted the
    way an interrupt writer leaves it, before the cycle reads the outcome.
    """
    real_run_case = service.run_case

    async def interrupted_run_case(**kwargs):
        case = await real_run_case(**kwargs)
        session = get_database().get_session_sync()
        try:
            run = session.get(InvestigationRun, kwargs["investigation_run_id"])
            assert run is not None
            run.status = InvestigationRunStatus.INTERRUPTED
            run.completed_at = _utcnow()
            session.commit()
        finally:
            session.close()
        return case

    monkeypatch.setattr(service, "run_case", interrupted_run_case)


# --------------------------------------------------------------------------
# (1) persisted failure -> exit 1
# --------------------------------------------------------------------------


def test_persisted_failure_exits_one_with_true_counts(monkeypatch, tmp_path):
    service = make_cycle_service(tmp_path, fail_query="Topic B")
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Topic A"), topic("Topic B"), topic("Topic C")])

    result = RUNNER.invoke(app, ["run-pipeline"])

    assert result.exit_code == 1
    assert "2 succeeded" in result.stdout
    assert "1 failed" in result.stdout
    assert "0 paused" in result.stdout
    assert "failed topic #2 Topic B" in result.stdout

    runs = all_runs(tmp_path)
    assert [run["query"] for run in runs] == ["Topic A", "Topic B", "Topic C"]
    assert [run["status"] for run in runs] == [
        InvestigationRunStatus.SUCCEEDED,
        InvestigationRunStatus.FAILED,
        InvestigationRunStatus.SUCCEEDED,
    ]
    failed_run = runs[1]
    assert failed_run["coverage"] == InvestigationCoverage.FAILED
    assert failed_run["error"]["stage"] == "INVESTIGATE"
    # The printed identifiers are this invocation's persisted case and run.
    assert f"case={failed_run['case_id']}" in result.stdout
    assert f"run={failed_run['run_id']}" in result.stdout


# --------------------------------------------------------------------------
# (2) raised topic does not stop later topics; a later failure is counted
# --------------------------------------------------------------------------


def test_dispatch_failure_is_failed_and_later_topics_still_run(monkeypatch, tmp_path):
    service = make_cycle_service(tmp_path, dispatch_boom_query="Topic B")
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Topic A"), topic("Topic B"), topic("Topic C")])

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 1
    payload = json_payload(result)
    assert payload["outcome"] == "failed"
    assert payload["exitCode"] == 1
    assert payload["requestedTopics"] == 3
    assert payload["counts"] == {
        "topics": 3,
        "succeeded": 2,
        "paused": 0,
        "failed": 1,
        "interrupted": 0,
    }
    assert [entry["query"] for entry in payload["topics"]] == [
        "Topic A",
        "Topic B",
        "Topic C",
    ]
    failed = payload["topics"][1]
    assert failed["outcome"] == "failed"
    # No run row was created, so no identifier is invented.
    assert failed["caseId"] is None
    assert failed["runId"] is None
    assert failed["runStatus"] is None
    assert "dispatch boom" in failed["error"]

    # Later topics ran: only A and C have persisted grouped runs.
    assert [run["query"] for run in all_runs(tmp_path)] == ["Topic A", "Topic C"]


def test_two_failures_report_accurate_counts_and_ids(monkeypatch, tmp_path):
    service = make_cycle_service(
        tmp_path, fail_query="Topic B", dispatch_boom_query="Topic C"
    )
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Topic A"), topic("Topic B"), topic("Topic C")])

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 1
    payload = json_payload(result)
    assert payload["counts"]["failed"] == 2
    assert payload["counts"]["succeeded"] == 1
    runs = {run["query"]: run for run in all_runs(tmp_path)}
    assert set(runs) == {"Topic A", "Topic B"}
    failed_stage = payload["topics"][1]
    assert failed_stage["runId"] == runs["Topic B"]["run_id"]
    assert failed_stage["caseId"] == runs["Topic B"]["case_id"]
    assert failed_stage["runStatus"] == "failed"
    dispatch_failed = payload["topics"][2]
    assert dispatch_failed["runId"] is None
    assert dispatch_failed["caseId"] is None


# --------------------------------------------------------------------------
# (3) missing run row / failure before the run row commits -> never success
# --------------------------------------------------------------------------


def test_missing_run_row_after_return_is_failed(monkeypatch, tmp_path):
    import asyncio

    service = make_cycle_service(tmp_path)
    # Seed one real successful case so a "latest run by query" lookup would find
    # a succeeded row that does not belong to the invocation under test.
    seeded = asyncio.run(
        service.run_case(
            query="Seed topic", output_dir=tmp_path, conflict="ukraine_war"
        )
    )
    seeded_runs = all_runs(tmp_path)
    assert [run["status"] for run in seeded_runs] == [InvestigationRunStatus.SUCCEEDED]

    async def returns_without_a_run(**_kwargs):
        return seeded

    monkeypatch.setattr(service, "run_case", returns_without_a_run)
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Seed topic")])

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 1
    payload = json_payload(result)
    entry = payload["topics"][0]
    assert entry["outcome"] == "failed"
    assert entry["runId"] is None
    assert entry["runStatus"] is None
    assert "missing" in entry["error"]
    # The earlier success is untouched and never adopted as this outcome.
    runs = all_runs(tmp_path)
    assert len(runs) == 1
    assert runs[0]["run_id"] == seeded_runs[0]["run_id"]
    assert runs[0]["status"] == InvestigationRunStatus.SUCCEEDED
    assert seeded.id == runs[0]["case_id"]


def test_second_invocation_abort_is_not_prior_run_success(monkeypatch, tmp_path):
    service = make_cycle_service(tmp_path)
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Topic A")])

    first = RUNNER.invoke(app, ["run-pipeline"])
    assert first.exit_code == 0
    assert [run["status"] for run in all_runs(tmp_path)] == [
        InvestigationRunStatus.SUCCEEDED
    ]

    original = service._get_or_create_case

    def boom(session, *, query, **kwargs):
        raise RuntimeError("dispatch boom before any run row exists")

    monkeypatch.setattr(service, "_get_or_create_case", boom)

    second = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert second.exit_code == 1
    payload = json_payload(second)
    assert payload["counts"]["failed"] == 1
    assert payload["topics"][0]["runId"] is None
    assert payload["topics"][0]["runStatus"] is None
    monkeypatch.setattr(service, "_get_or_create_case", original)
    assert [run["status"] for run in all_runs(tmp_path)] == [
        InvestigationRunStatus.SUCCEEDED
    ]


# --------------------------------------------------------------------------
# (4) pauses and an empty configuration are not failures
# --------------------------------------------------------------------------


def test_intentional_pause_is_not_a_failure(monkeypatch, tmp_path):
    service = make_cycle_service(tmp_path)
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Paused topic", mode="blocked")])

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 0
    payload = json_payload(result)
    assert payload["outcome"] == "paused"
    assert payload["counts"] == {
        "topics": 1,
        "succeeded": 0,
        "paused": 1,
        "failed": 0,
        "interrupted": 0,
    }
    runs = all_runs(tmp_path)
    assert len(runs) == 1
    assert runs[0]["status"] == InvestigationRunStatus.PAUSED
    assert runs[0]["coverage"] == InvestigationCoverage.PARTIAL
    assert payload["topics"][0]["runId"] == runs[0]["run_id"]
    assert payload["topics"][0]["runStatus"] == "paused"


def test_paused_and_failed_topics_classify_as_failed_and_exit_one(
    monkeypatch, tmp_path
):
    """A cycle with both paused and failed topics must report failed, not paused."""
    service = make_cycle_service(tmp_path, fail_query="Failed topic")
    install_cli(monkeypatch, tmp_path, service)
    write_topics(
        tmp_path,
        [topic("Paused topic", mode="blocked"), topic("Failed topic")],
    )

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 1
    payload = json_payload(result)
    assert payload["outcome"] == "failed"
    assert payload["exitCode"] == 1
    assert payload["counts"] == {
        "topics": 2,
        "succeeded": 0,
        "paused": 1,
        "failed": 1,
        "interrupted": 0,
    }
    assert [entry["outcome"] for entry in payload["topics"]] == [
        "paused",
        "failed",
    ]


def test_empty_configuration_is_an_explicit_no_op(monkeypatch, tmp_path):
    service = make_cycle_service(tmp_path)
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [])

    human = RUNNER.invoke(app, ["run-pipeline"])
    assert human.exit_code == 0
    assert "nothing to run" in human.stdout

    machine = RUNNER.invoke(app, ["run-pipeline", "--json"])
    assert machine.exit_code == 0
    payload = json_payload(machine)
    assert payload["outcome"] == "no-op"
    assert payload["topics"] == []
    assert payload["counts"] == {
        "topics": 0,
        "succeeded": 0,
        "paused": 0,
        "failed": 0,
        "interrupted": 0,
    }
    assert all_runs(tmp_path) == []


# --------------------------------------------------------------------------
# (5) invalid configuration, interruptions, cancellation
# --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "contents",
    [
        None,  # file missing
        "topics: [unclosed\n",
        "topics: nope\n",
        "- just a list\n",
        "topics:\n  - conflict: ukraine_war\n",
        "topics:\n  - query: '   '\n",
        "topics:\n  - just-a-string\n",
    ],
)
def test_invalid_configuration_exits_two_before_any_service_work(
    monkeypatch, tmp_path, contents
):
    monkeypatch.chdir(tmp_path)
    # A valid runtime config so the rejection is provably about the topic file.
    write_runtime_config(tmp_path)
    if contents is not None:
        (tmp_path / "topics.yaml").write_text(contents, encoding="utf-8")

    def forbidden(*_args, **_kwargs):
        raise AssertionError("service must not be constructed for bad configuration")

    monkeypatch.setattr(pipeline_mod, "build_case_service", forbidden)

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 2
    payload = json_payload(result)
    assert payload["outcome"] == "invalid-configuration"
    assert payload["exitCode"] == 2
    assert payload["counts"]["topics"] == 0
    assert payload["error"]
    # Diagnostics never pollute the machine stream.
    assert "invalid-configuration" in result.stdout
    stderr = getattr(result, "stderr", "")
    if stderr:
        assert "Config file not found" in stderr or "topics.yaml" in stderr
    session = init_database(str(tmp_path / "triangulate.db")).get_session_sync()
    try:
        assert session.execute(select(TopicCase)).scalars().all() == []
        assert session.execute(select(InvestigationRun)).scalars().all() == []
    finally:
        session.close()


def test_missing_runtime_config_exits_two(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    write_topics(tmp_path, [topic("Topic A")])

    result = RUNNER.invoke(app, ["run-pipeline"])

    assert result.exit_code == 2
    assert "Runtime configuration not found" in result.stdout
    assert all_runs(tmp_path) == []


@pytest.mark.parametrize(
    "contents",
    [
        "[ai\nmodel = 'x'\n",  # toml.TomlDecodeError
        "database = 'nope'\n",  # non-table section
        "ai = 'nope'\n",  # non-table section read by the service constructor
        "[database]\npath = 123\n",  # non-string path
        '[database]\npath = "bad\\u0000path"\n',  # NUL rejected by path resolution
    ],
)
def test_malformed_runtime_config_exits_two_without_creating_storage(
    monkeypatch, tmp_path, contents
):
    """A config-shaped failure is exit 2 and never initializes storage.

    ``build_case_service`` creates and migrates the database before the service
    is usable, so the preflight must reject these shapes first. Asserting that no
    ``*.db`` file exists proves the read-only path ran ahead of storage work.
    """
    monkeypatch.chdir(tmp_path)
    write_runtime_config(tmp_path, contents)
    write_topics(tmp_path, [topic("Topic A")])

    def forbidden(*_args, **_kwargs):
        raise AssertionError("storage must not be initialized for bad configuration")

    monkeypatch.setattr(pipeline_mod, "build_case_service", forbidden)

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 2
    payload = json_payload(result)
    assert payload["outcome"] == "invalid-configuration"
    assert payload["exitCode"] == 2
    assert payload["error"]
    assert database_files(tmp_path) == []

    human = RUNNER.invoke(app, ["run-pipeline"])
    assert human.exit_code == 2
    assert human.stdout.strip()


def test_storage_failure_after_valid_config_is_not_a_config_error(
    monkeypatch, tmp_path
):
    """A genuine storage/runtime failure is an invocation failure (exit 1), not 2."""
    monkeypatch.chdir(tmp_path)
    write_runtime_config(tmp_path)
    write_topics(tmp_path, [topic("Topic A")])

    def broken_service(*_args, **_kwargs):
        raise PermissionError("unable to open database file")

    monkeypatch.setattr(pipeline_mod, "build_case_service", broken_service)

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 1
    payload = json_payload(result)
    assert payload["outcome"] == "failed"
    assert payload["exitCode"] == 1
    assert "unable to open database file" in payload["error"]
    assert database_files(tmp_path) == []


def test_human_diagnostic_keeps_config_section_names(monkeypatch, tmp_path):
    """Rich markup must not swallow ``[database]`` in a human diagnostic."""
    monkeypatch.chdir(tmp_path)
    write_runtime_config(tmp_path, 'database = "nope"\n')
    write_topics(tmp_path, [topic("Topic A")])
    monkeypatch.setattr(
        pipeline_mod,
        "build_case_service",
        lambda *a, **k: (_ for _ in ()).throw(
            AssertionError("storage must not be initialized")
        ),
    )

    result = RUNNER.invoke(app, ["run-pipeline"])

    assert result.exit_code == 2
    # The section token must survive Rich markup rather than being parsed as a tag.
    assert "[database]" in result.stdout
    assert "Runtime configuration" in result.stdout


def test_persisted_interruption_stops_the_cycle(monkeypatch, tmp_path):
    service = make_cycle_service(tmp_path)
    force_interrupted(service, monkeypatch)
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Topic A"), topic("Topic B")])

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 1
    payload = json_payload(result)
    assert payload["outcome"] == "interrupted"
    assert payload["counts"] == {
        "topics": 1,
        "succeeded": 0,
        "paused": 0,
        "failed": 0,
        "interrupted": 1,
    }
    entry = payload["topics"][0]
    assert entry["runStatus"] == "interrupted"
    assert entry["runId"] is not None
    # Later topics were not started and the interrupted topic was not retried.
    runs = all_runs(tmp_path)
    assert len(runs) == 1
    assert runs[0]["status"] == InvestigationRunStatus.INTERRUPTED
    assert runs[0]["query"] == "Topic A"


def test_still_running_grouped_run_is_interrupted_and_stops_cycle(
    monkeypatch, tmp_path
):
    """A grouped run left RUNNING is an interruption and stops later topics."""
    service = make_cycle_service(tmp_path)
    real_run_case = service.run_case

    async def leaves_run_running(**kwargs):
        case = await real_run_case(**kwargs)
        session = get_database().get_session_sync()
        try:
            run = session.get(InvestigationRun, kwargs["investigation_run_id"])
            assert run is not None
            run.status = InvestigationRunStatus.RUNNING
            run.completed_at = None
            session.commit()
        finally:
            session.close()
        return case

    monkeypatch.setattr(service, "run_case", leaves_run_running)
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Topic A"), topic("Topic B")])

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 1
    payload = json_payload(result)
    assert payload["outcome"] == "interrupted"
    assert payload["counts"] == {
        "topics": 1,
        "succeeded": 0,
        "paused": 0,
        "failed": 0,
        "interrupted": 1,
    }
    assert payload["requestedTopics"] == 2
    entry = payload["topics"][0]
    assert entry["outcome"] == "interrupted"
    assert entry["runStatus"] == "running"
    assert entry["runId"] is not None
    assert "still running" in entry["error"]
    # Later topics were not started.
    runs = all_runs(tmp_path)
    assert [run["query"] for run in runs] == ["Topic A"]
    assert runs[0]["status"] == InvestigationRunStatus.RUNNING


def test_writer_conflict_is_an_interruption(monkeypatch, tmp_path):
    service = make_cycle_service(tmp_path, conflict_query="Topic B")
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Topic A"), topic("Topic B"), topic("Topic C")])

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    assert result.exit_code == 1
    payload = json_payload(result)
    assert payload["counts"] == {
        "topics": 2,
        "succeeded": 1,
        "paused": 0,
        "failed": 0,
        "interrupted": 1,
    }
    assert payload["requestedTopics"] == 3
    assert payload["topics"][1]["outcome"] == "interrupted"
    assert payload["topics"][1]["runId"] is None
    assert [run["query"] for run in all_runs(tmp_path)] == ["Topic A"]


def test_keyboard_interrupt_is_not_an_ordinary_failure(monkeypatch, tmp_path):
    service = make_cycle_service(tmp_path)

    async def interrupted(**_kwargs):
        raise KeyboardInterrupt

    monkeypatch.setattr(service, "run_case", interrupted)
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Topic A")])

    result = RUNNER.invoke(app, ["run-pipeline"])

    assert result.exit_code != 0
    assert "run-pipeline finished" not in result.stdout
    assert all_runs(tmp_path) == []


@pytest.mark.asyncio
async def test_cancellation_propagates_from_the_cycle(monkeypatch, tmp_path):
    import asyncio

    service = make_cycle_service(tmp_path)

    async def cancelled(**_kwargs):
        raise asyncio.CancelledError

    monkeypatch.setattr(service, "run_case", cancelled)
    with pytest.raises(asyncio.CancelledError):
        await service.run_monitor_cycle_report([topic("Topic A")], output_root=tmp_path)


def test_legacy_cycle_wrapper_keeps_its_list_shape(monkeypatch, tmp_path):
    import asyncio

    service = make_cycle_service(tmp_path, dispatch_boom_query="Topic B")
    monkeypatch.chdir(tmp_path)

    cases = asyncio.run(
        service.run_monitor_cycle(
            [topic("Topic A"), topic("Topic B"), topic("Topic C")], output_root=tmp_path
        )
    )

    assert [case.query for case in cases] == ["Topic A", "Topic C"]


# --------------------------------------------------------------------------
# (6) recurring monitor loop
# --------------------------------------------------------------------------


def test_monitor_cycle_failure_is_logged_and_the_loop_reaches_second_cycle(
    monkeypatch, tmp_path
):
    import time as time_module

    service = make_cycle_service(tmp_path, dispatch_boom_query="Topic B")
    monkeypatch.chdir(tmp_path)
    write_runtime_config(tmp_path)
    monkeypatch.setattr(cases_mod, "build_case_service", lambda *a, **k: service)
    topics_path = tmp_path / "topics.yaml"
    topics_path.write_text(
        yaml.safe_dump({"topics": [topic("Topic A"), topic("Topic B")]}),
        encoding="utf-8",
    )
    sleeps: list[float] = []

    def fake_sleep(seconds):
        sleeps.append(seconds)
        if len(sleeps) == 2:
            raise KeyboardInterrupt

    monkeypatch.setattr(time_module, "sleep", fake_sleep)

    result = RUNNER.invoke(app, ["monitor", "--start", "-t", str(topics_path)])

    assert result.exit_code == 0
    assert len(sleeps) == 2, "the loop reached a second cycle after a topic failure"
    assert "Monitor stopped" in result.stdout
    assert "1 failed" in result.stdout
    # Cycle 2 re-ran the healthy topic; the failing topic never created a row.
    runs = all_runs(tmp_path)
    assert [run["query"] for run in runs] == ["Topic A", "Topic A"]
    assert [run["sequence"] for run in runs] == [1, 2]


@pytest.mark.parametrize(
    "case",
    ["missing_topics_config", "malformed_runtime_config"],
)
def test_monitor_preflight_exits_two(monkeypatch, tmp_path, case):
    monkeypatch.chdir(tmp_path)

    def forbidden(*_args, **_kwargs):
        raise AssertionError("storage must not be initialized for bad configuration")

    monkeypatch.setattr(cases_mod, "build_case_service", forbidden)

    if case == "missing_topics_config":
        topics_path = tmp_path / "nope.yaml"
        expected_message = "Config file not found"
    else:
        write_runtime_config(tmp_path, "[ai\nmodel = 'x'\n")
        topics_path = tmp_path / "topics.yaml"
        topics_path.write_text(
            yaml.safe_dump({"topics": [topic("Topic A")]}), encoding="utf-8"
        )
        expected_message = "Runtime configuration is unusable"

    result = RUNNER.invoke(app, ["monitor", "--start", "-t", str(topics_path)])

    assert result.exit_code == 2
    assert expected_message in result.stdout
    assert database_files(tmp_path) == []


# --------------------------------------------------------------------------
# (7) machine summary contract
# --------------------------------------------------------------------------


def test_json_summary_is_machine_only_and_stable(monkeypatch, tmp_path):
    service = make_cycle_service(tmp_path, fail_query="Topic B")
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Topic A"), topic("Topic B")])

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    payload = json_payload(result)
    assert payload["command"] == "run-pipeline"
    assert payload["exitCode"] == result.exit_code == 1
    assert result.stdout.strip() == json.dumps(payload, sort_keys=True)
    assert "\x1b[" not in result.stdout
    assert "[bold]" not in result.stdout
    # Stable input order and bounded, credential-free diagnostics.
    assert [entry["index"] for entry in payload["topics"]] == [0, 1]
    for entry in payload["topics"]:
        assert entry["error"] is None or len(entry["error"]) <= 512
        assert "sk-" not in (entry["error"] or "")

    human = RUNNER.invoke(app, ["run-pipeline"])
    assert human.exit_code == 1
    assert "run-pipeline finished:" in human.stdout


def test_long_topic_error_is_bounded(monkeypatch, tmp_path):
    from src.cases.service import MAX_ERROR_MESSAGE_CHARS

    service = make_cycle_service(tmp_path)

    async def explode(**_kwargs):
        raise RuntimeError("investigation boom " + "x" * 2000)

    monkeypatch.setattr(service, "run_case", explode)
    install_cli(monkeypatch, tmp_path, service)
    write_topics(tmp_path, [topic("Topic A")])

    result = RUNNER.invoke(app, ["run-pipeline", "--json"])

    payload = json_payload(result)
    error = payload["topics"][0]["error"]
    assert len(error) == MAX_ERROR_MESSAGE_CHARS + len(" [truncated]")
    assert not re.search(r"x{600}", error)
