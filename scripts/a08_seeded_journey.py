#!/usr/bin/env python3
"""A08 seeded integration journey: real orchestration, disposable SQLite/output.

This is the local/disposable seeded harness approved for A08. It deliberately
stops short of the separately-approved CI surface: it creates no workflow file
and no CI-only Playwright configuration.

What it does
------------
* Builds three independent profile roots (``cli``, ``main``, ``quality``), each
  with its own temporary SQLite database, synthetic ``config.toml`` and output
  root. The checkout database and output are never opened.
* Seeds cases through the real ``TopicCaseService.run_case`` /
  ``rerun_case`` orchestration. Only the feed fetch and the article workflow
  are stubbed; there is no provider, network or live-database access.
* Drives the real CLI (``run-pipeline --json`` and ``case rerun --resume``) in
  subprocesses against the disposable databases, so exit codes and machine
  JSON are the product's own.
* Starts FastAPI and Vite only on loopback ports that were selected by binding
  ``:0`` and are verified free before spawn. Both processes are owned by this
  script and are stopped on exit; an occupied port is a stop, never a reuse.
* Verifies seeded identity against SQLite and the API *before* any browser
  assertion, writes ``journey.json`` for the Playwright spec, then runs the
  seeded Chromium journey with the configured API base only (no static fixture
  fallback).

Usage
-----
    uv run python scripts/a08_seeded_journey.py run \
        --evidence-dir /tmp/a08-seeded-$(date +%s)

The evidence directory must be outside the repository. Nothing in this script
commits, pushes, deploys or talks to a live provider.

Preconditions: the project's uv environment is already synced and
`frontend/node_modules` (including the installed Chrome channel) is present.
Child CLI/API invocations use `uv run --no-sync --offline`, so this harness
does not resolve or download dependencies.
"""

from __future__ import annotations

import argparse
import atexit
import hashlib
import json
import os
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

#: Profile names. Each gets its own root, database and output directory.
PROFILE_NAMES = ("cli", "main", "quality")

#: Synthetic runtime configuration. No provider URL, key or checkout path.
SYNTHETIC_CONFIG_TEXT = """\
[ai]
model = "a08-test-model"

[logging]
level = "WARNING"
file = "logs/triangulate.log"
"""

#: Deterministic synthetic articles. Content is invented and contains the exact
#: quotation each claim proposes (a validated exact alignment).
ARTICLES: list[dict[str, Any]] = [
    {
        "url": "https://a08.example/harbour-a",
        "title": "A08 Harbour wire report",
        "source": "Harbour Wire",
        "published_at": "2026-03-08T12:00:00+00:00",
        "content": (
            "The harbour authority ordered an evacuation near the northern pier. "
            "Quartz inspections continue while residents await the tide report. "
            "Harbourwatch log entry one records the order."
        ),
        "relevance_score": 0.95,
    },
    {
        "url": "https://a08.example/harbour-b",
        "title": "A08 Harbour dispatch",
        "source": "Harbour Dispatch",
        "published_at": "2026-03-08T12:05:00+00:00",
        "content": (
            "The coastal office confirmed a temporary closure of the west quay. "
            "Tidal readings remained stable through the afternoon. "
            "Harbourwatch log entry two records the closure."
        ),
        "relevance_score": 0.9,
    },
    {
        "url": "https://a08.example/harbour-c",
        "title": "A08 Harbour background",
        "source": "Harbour Background",
        "published_at": "2026-03-08T12:10:00+00:00",
        "content": (
            "A separate dispatch described the same evacuation order without naming an agency. "
            "The report repeated the northern pier location. "
            "Harbourwatch log entry three records the dispatch."
        ),
        "relevance_score": 0.85,
    },
]

QUOTES = {
    "https://a08.example/harbour-a": "Quartz inspections continue",
    "https://a08.example/harbour-b": "Tidal readings remained stable",
    "https://a08.example/harbour-c": "The report repeated the northern pier location",
}

CLAIMS = {
    "https://a08.example/harbour-a": (
        "The harbour authority ordered an evacuation near the northern pier."
    ),
    "https://a08.example/harbour-b": (
        "The coastal office confirmed a temporary closure of the west quay."
    ),
    "https://a08.example/harbour-c": (
        "A separate dispatch described the same evacuation order."
    ),
}

PROFILE_QUERIES = {
    "cli": "A08 CLI seeded case",
    "main": "A08 main seeded case",
    "quality": "A08 quality seeded case",
}


# ---------------------------------------------------------------------------
# Synthetic payloads (the only stubs in the journey)
# ---------------------------------------------------------------------------


def _source_outcome(article_count: int) -> dict[str, Any]:
    return {
        "source_name": "A08 Example",
        "source_url": "https://a08.example/feed.xml",
        "source_type": "rss",
        "fetch_strategy": "rss",
        "status": "success_with_items",
        "attempted": True,
        "article_count": article_count,
        "error": None,
        "warning": None,
        "reason": None,
    }


def fetch_payload(articles: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """A TopicFetcher-shaped result with honest acquisition coverage."""
    from src.ingester.topic_fetcher import describe_source_outcomes

    selected = list(articles if articles is not None else ARTICLES)
    outcome = _source_outcome(len(selected))
    summary = describe_source_outcomes([outcome], requested_count=1)
    return {
        "articles": [dict(article) for article in selected],
        "conflict": "ukraine_war",
        "queries_generated": ["a08 harbour"],
        "source_plan": [{"name": "A08 Example"}],
        "source_plan_total": 1,
        "source_outcomes": [outcome],
        "sources_used": ["A08 Example"],
        "articles_fetched": len(selected),
        "articles_processed": len(selected),
        "acquisition_coverage": summary["coverage"],
        "acquisition_counts": summary["counts"],
    }


def _article_link(article: dict[str, Any]) -> str:
    link = article.get("link") or article.get("url")
    if not isinstance(link, str) or link not in QUOTES:
        raise RuntimeError(f"Unexpected synthetic article link: {link!r}")
    return link


def _valid_event(article: dict[str, Any]) -> dict[str, Any]:
    link = _article_link(article)
    quote = QUOTES[link]
    content = str(article.get("content") or "")
    start = content.index(quote)
    return {
        "id": "temporary",
        "timestamp": article.get("timestamp")
        or datetime(2026, 3, 8, 12, 0, tzinfo=UTC),
        "title": article.get("title") or "A08 synthetic article",
        "summary": content[:500],
        "verification_status": "ALLEGED",
        "claims": [
            {
                "claim": CLAIMS[link],
                "who": ["Harbour authority"],
                "verification_status": "ALLEGED",
                "source_quote": quote,
                "source_quote_start": start,
                "source_quote_end": start + len(quote),
            }
        ],
        "narratives": [],
        # No party routing: the journey is about case/evidence/report truth, and
        # the party branch is a separate article-level workflow.
        "parties": [],
        "extraction_outcome": {
            "status": "valid",
            "quote_proposals_trusted": True,
            "scope_start": 0,
            "scope_end": len(content),
            "body_char_count": len(content),
            "input_limit": 20000,
            "source_available": True,
            "reason": "structured_output",
        },
    }


def process_event(article: dict[str, Any], scenario: str) -> dict[str, Any] | None:
    """Per-article extraction stub. ``None`` is the fallback/unavailable result."""
    if scenario == "fail-investigate":
        raise RuntimeError("A08 synthetic investigation failure")
    if scenario == "withhold":
        return None
    if scenario == "degraded" and _article_link(article) == "https://a08.example/harbour-b":
        return None
    return _valid_event(article)


class FakePartyWorkflow:
    """Deterministic party branch stub; the journey never depends on a model."""

    async def ainvoke(self, state: dict[str, Any]) -> dict[str, Any]:
        return {
            "parties": {"parties": []},
            "party_investigations": [],
            "final_determinations": [],
            "event_summary": {},
        }


def install_instance_stubs(service, scenario: str) -> None:
    async def fake_fetch(*_args, **_kwargs):
        return fetch_payload()

    async def fake_process(article):
        return process_event(article, scenario)

    service.party_workflow = FakePartyWorkflow()
    service.topic_fetcher.fetch_articles_by_topic = fake_fetch
    service.ai_workflow.process_article = fake_process


def install_class_stubs(scenario: str) -> None:
    """Patch the classes before a real CLI invocation creates its service."""
    from src.ai import workflow as workflow_module
    from src.cases import service as service_module
    from src.ingester import topic_fetcher as topic_fetcher_module

    async def fake_fetch(self, *_args, **_kwargs):
        return fetch_payload()

    async def fake_process(self, article):
        return process_event(article, scenario)

    topic_fetcher_module.TopicFetcher.fetch_articles_by_topic = fake_fetch
    workflow_module.AIWorkflow.process_article = fake_process
    service_module.create_party_investigation_workflow = lambda: FakePartyWorkflow()


# ---------------------------------------------------------------------------
# Profiles
# ---------------------------------------------------------------------------


@dataclass
class Profile:
    name: str
    root: Path
    database: Path
    output: Path
    query: str
    case_id: str | None = None
    api_port: int | None = None
    vite_port: int | None = None
    api_process: subprocess.Popen | None = None
    vite_process: subprocess.Popen | None = None
    evidence: dict[str, Any] = field(default_factory=dict)

    def prepare(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        self.output.mkdir(parents=True, exist_ok=True)
        (self.root / "config.toml").write_text(SYNTHETIC_CONFIG_TEXT, encoding="utf-8")
        # A source pack directory only removes a bootstrap exception; no feed is
        # read by the stubbed fetcher.
        (self.root / "data" / "source" / "ukraine_war").mkdir(parents=True, exist_ok=True)
        (self.root / "logs").mkdir(parents=True, exist_ok=True)

    @property
    def case(self) -> str:
        if self.case_id is None:
            raise RuntimeError(f"Profile {self.name} has no seeded case")
        return self.case_id

    @property
    def base_url(self) -> str:
        if self.vite_port is None:
            raise RuntimeError(f"Vite port is not assigned for profile {self.name}")
        return f"http://127.0.0.1:{self.vite_port}"


def write_topics(profile: Profile, *, max_articles: int) -> None:
    # A tiny hand-written YAML document; no PyYAML dependency is added here.
    text = (
        "topics:\n"
        f"  - query: {json.dumps(profile.query)}\n"
        "    conflict: ukraine_war\n"
        "    confirmed_parties:\n"
        "      - Harbour authority\n"
        f"    max_articles: {max_articles}\n"
        "    relevance_threshold: 0.1\n"
        "    automation_mode: autonomous\n"
    )
    (profile.root / "topics.yaml").write_text(text, encoding="utf-8")


def _init_profile_database(profile: Profile) -> None:
    from src.storage import init_database
    from src.storage.migrations import run_migrations

    init_database(str(profile.database))
    run_migrations(str(profile.database))


def _dispose_database() -> None:
    from src.storage import get_database

    try:
        get_database().engine.dispose()
    except Exception:  # pragma: no cover - best-effort cleanup
        pass


@contextmanager
def _profile_cwd(profile: Profile):
    """Run in-process seeding from the profile root (relative output paths)."""
    previous = Path.cwd()
    os.chdir(profile.root)
    try:
        yield
    finally:
        os.chdir(previous)


def seed_initial_run(profile: Profile, *, max_articles: int, scenario: str = "valid"):
    """Run one real initial invocation in-process against the profile DB."""
    _init_profile_database(profile)
    from src.cases import TopicCaseService

    with _profile_cwd(profile):
        service = TopicCaseService(
            {"ai": {"model": "a08-test-model"}}, output_root=Path("output")
        )
        install_instance_stubs(service, scenario)
        import asyncio

        case = asyncio.run(
            service.run_case(
                query=profile.query,
                output_dir=Path("output"),
                conflict="ukraine_war",
                confirmed_parties=["Harbour authority"],
                max_articles=max_articles,
                relevance_threshold=0.1,
                automation_mode="autonomous",
            )
        )
    profile.case_id = case.id
    return service, case


# ---------------------------------------------------------------------------
# Read-only verification helpers
# ---------------------------------------------------------------------------


def _connect(profile: Profile) -> sqlite3.Connection:
    connection = sqlite3.connect(str(profile.database))
    connection.execute("PRAGMA query_only = ON")
    connection.row_factory = sqlite3.Row
    return connection


def _json_object(value: Any) -> dict[str, Any]:
    if not value:
        return {}
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _json_nullable(value: Any) -> Any:
    if not value:
        return None
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return None


def _enum_text(value: Any) -> Any:
    return str(value).lower() if value is not None else None


def _as_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _run_rows(profile: Profile) -> list[dict[str, Any]]:
    with _connect(profile) as connection:
        rows = connection.execute(
            "SELECT id, sequence, status, coverage, parameter_snapshot, "
            "coverage_details, error_json, result_snapshot_id "
            "FROM investigation_runs WHERE case_id = ? ORDER BY sequence",
            (profile.case,),
        ).fetchall()
    return [
        {
            "id": row["id"],
            "sequence": row["sequence"],
            "status": _enum_text(row["status"]),
            "coverage": _enum_text(row["coverage"]),
            "parameterSnapshot": _json_object(row["parameter_snapshot"]),
            "coverageDetails": _json_object(row["coverage_details"]),
            "error": _json_nullable(row["error_json"]),
            "resultSnapshotId": row["result_snapshot_id"],
        }
        for row in rows
    ]


def _case_row(profile: Profile) -> dict[str, Any]:
    with _connect(profile) as connection:
        row = connection.execute(
            "SELECT id, query, status, current_stage, report_path, "
            "latest_manifest_path, article_count, event_count "
            "FROM topic_cases WHERE id = ?",
            (profile.case,),
        ).fetchone()
    if row is None:
        raise RuntimeError(f"Seeded case {profile.case} is missing")
    record = dict(row)
    record["status"] = _enum_text(record.get("status"))
    record["current_stage"] = _enum_text(record.get("current_stage"))
    return record


def _case_article_ids_ordered(profile: Profile) -> list[str]:
    with _connect(profile) as connection:
        rows = connection.execute(
            "SELECT id, url FROM case_articles WHERE case_id = ? "
            "ORDER BY relevance_score DESC, url ASC",
            (profile.case,),
        ).fetchall()
    return [row["id"] for row in rows]


def _case_article_count(profile: Profile) -> int:
    with _connect(profile) as connection:
        row = connection.execute(
            "SELECT COUNT(*) FROM case_articles WHERE case_id = ?",
            (profile.case,),
        ).fetchone()
    return _as_int(row[0] if row is not None else 0)


def _run_artifact_event_count(profile: Profile, run_id: str) -> int | None:
    """Event ids recorded by one invocation's investigation artifact."""
    with _connect(profile) as connection:
        row = connection.execute(
            "SELECT a.payload_json FROM case_artifacts a "
            "JOIN case_stage_runs s ON a.stage_run_id = s.id "
            "WHERE s.case_id = ? AND s.investigation_run_id = ? "
            "AND a.artifact_type = 'investigation_result' "
            "ORDER BY a.created_at DESC LIMIT 1",
            (profile.case, run_id),
        ).fetchone()
    if row is None:
        return None
    payload = _json_object(row["payload_json"])
    return len(payload.get("event_ids") or [])


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _artifact_evidence(profile: Profile, run_id: str) -> dict[str, Any]:
    """Read one run's published artifact descriptors and checked bytes."""
    from src.cases.artifact_reader import list_run_artifacts, read_run_artifact
    from src.storage import get_database

    session = get_database().get_session_sync()
    try:
        descriptors = list_run_artifacts(
            session, case_id=profile.case, run_id=run_id
        )
        if descriptors is None:
            raise RuntimeError(f"Run {run_id} is not visible for {profile.case}")
        items: dict[str, Any] = {}
        for descriptor in descriptors:
            download = read_run_artifact(
                session,
                case_id=profile.case,
                run_id=run_id,
                artifact_id=descriptor["artifactId"],
                output_root=profile.output,
                # A CLI invocation records its report path relative to the
                # profile working directory; attribute it there, never to the
                # checkout's working directory.
                cwd=profile.root,
            )
            items[descriptor["type"]] = {
                "artifactId": descriptor["artifactId"],
                "displayName": descriptor["displayName"],
                "downloadUrl": descriptor["downloadUrl"],
                "publishedAt": descriptor.get("publishedAt"),
                "sha256": _sha256(download.content),
                "bytes": len(download.content),
                "mediaType": download.media_type,
                "filename": download.filename,
            }
        return items
    finally:
        session.close()


def _report_document(profile: Profile) -> dict[str, Any]:
    from src.cases import TopicCaseService

    with _profile_cwd(profile):
        service = TopicCaseService(
            {"ai": {"model": "a08-test-model"}}, output_root=Path("output")
        )
        payload = service.get_current_report(profile.case)
    if payload is None:
        raise RuntimeError(f"No current report document for {profile.case}")
    return payload


def _apply_conflicting_raw_relation(profile: Profile) -> dict[str, Any]:
    """Seed one legacy-style raw relation that conflicts with its effective one.

    The link keeps its trusted collector provenance and exact anchor, so the
    reader resolves the effective relation to ``reported_by`` while the raw
    stored diagnostic says ``supports``. The graph must follow the effective
    relation and never turn the raw value into support.
    """
    from sqlalchemy import select

    from src.cases.evidence import resolve_effective_relationship
    from src.storage import Claim, ClaimEvidenceLink, Event, get_database

    session = get_database().get_session_sync()
    try:
        link = (
            session.execute(
                select(ClaimEvidenceLink)
                .join(Claim, ClaimEvidenceLink.claim_id == Claim.id)
                .join(Event, Claim.event_id == Event.id)
                .where(
                    Event.case_id == profile.case,
                    ClaimEvidenceLink.alignment_status == "exact",
                    ClaimEvidenceLink.assessment_origin == "collector",
                    ClaimEvidenceLink.capture_id.isnot(None),
                )
                .order_by(ClaimEvidenceLink.id)
            )
            .scalars()
            .first()
        )
        if link is None:
            raise RuntimeError("No exact collector link to seed a raw/effective conflict")
        link.relation = "supports"
        session.commit()
        resolution = resolve_effective_relationship(
            stored_relation=link.relation,
            alignment_status=link.alignment_status,
            assessment_origin=link.assessment_origin,
            assessment_version=link.assessment_version,
            exact_anchor=(link.alignment_status == "exact"),
            collector_generated=(link.assessment_origin == "collector"),
        )
        return {
            "linkId": link.id,
            "rawRelation": link.relation,
            "effectiveRelation": resolution.effective_relationship,
            "claimId": link.claim_id,
            "evidenceId": link.evidence_id,
        }
    finally:
        session.close()


# ---------------------------------------------------------------------------
# CLI subprocesses
# ---------------------------------------------------------------------------


def _clean_env(profile: Profile, scenario: str) -> dict[str, str]:
    env = os.environ.copy()
    for key in (
        "LLM_API_KEY",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "NEWSAPI_KEY",
        "LANGSMITH_API_KEY",
        "LANGSMITH_TRACING",
        "LLM_PROVIDER",
    ):
        env.pop(key, None)
    env.update(
        {
            "DATABASE_PATH": str(profile.database),
            "TRIANGULATE_OUTPUT_ROOT": str(profile.output),
            "A08_STUB_SCENARIO": scenario,
            "A08_PROFILE_DIR": str(profile.root),
            "PYTHONPATH": str(REPO_ROOT),
            "UV_OFFLINE": "1",
            "LOG_LEVEL": "WARNING",
            "PYTHONUNBUFFERED": "1",
        }
    )
    return env


def _uv_command(*args: str) -> list[str]:
    # ``--no-sync``/``--offline`` keep the harness reproducible and prevent a
    # network-backed environment resolution during verification.
    return [
        "uv",
        "run",
        "--project",
        str(REPO_ROOT),
        "--no-sync",
        "--offline",
        "python",
        str(REPO_ROOT / "scripts" / "a08_seeded_journey.py"),
        *args,
    ]


def run_cli(
    profile: Profile,
    cli_args: list[str],
    *,
    scenario: str,
    timeout: int = 300,
) -> dict[str, Any]:
    command = _uv_command(
        "invoke-cli",
        "--profile-dir",
        str(profile.root),
        "--scenario",
        scenario,
        "--",
        *cli_args,
    )
    started = time.monotonic()
    completed = subprocess.run(
        command,
        cwd=profile.root,
        env=_clean_env(profile, scenario),
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )
    return {
        "args": cli_args,
        "scenario": scenario,
        "command": "uv run --no-sync --offline python scripts/a08_seeded_journey.py invoke-cli ...",
        "exitCode": completed.returncode,
        "stdout": completed.stdout,
        "stderr": completed.stderr,
        "durationSeconds": round(time.monotonic() - started, 3),
    }


def invoke_cli(profile_dir: Path, scenario: str, argv: list[str]) -> int:
    """Internal subcommand: run the real Typer CLI with class-level stubs."""
    os.chdir(profile_dir)
    install_class_stubs(scenario)
    from src.cli.main import main

    sys.argv = ["triangulate", *argv]
    try:
        main()
    except SystemExit as exc:  # Typer/Click exit code
        return int(exc.code or 0)
    return 0


# ---------------------------------------------------------------------------
# Ports, processes, cleanup
# ---------------------------------------------------------------------------


_STARTED_PROCESSES: list[subprocess.Popen] = []


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return _as_int(probe.getsockname()[1], -1)


def _port_is_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def _claim_port(port: int, label: str) -> None:
    if not _port_is_free(port):
        raise RuntimeError(
            f"{label} port {port} is occupied; refusing to reuse an unknown service"
        )


def _listening_socket_inodes(port: int) -> set[str]:
    """Inodes of listening TCP sockets on ``port`` (IPv4 and IPv6)."""
    inodes: set[str] = set()
    for path in (Path("/proc/net/tcp"), Path("/proc/net/tcp6")):
        try:
            lines = path.read_text(encoding="utf-8").splitlines()[1:]
        except OSError:
            continue
        for line in lines:
            parts = line.split()
            if len(parts) < 10:
                continue
            local_address, state, inode = parts[1], parts[3], parts[9]
            if state.upper() != "0A":  # TCP LISTEN
                continue
            try:
                local_port = int(local_address.rsplit(":", 1)[1], 16)
            except (IndexError, ValueError):
                continue
            if local_port == port:
                inodes.add(inode)
    return inodes


def _process_group_owns_socket(pgid: int, inodes: set[str]) -> bool:
    """True when any PID in ``pgid`` holds one of the listening socket inodes."""
    if not inodes:
        return False
    targets = {f"socket:[{inode}]" for inode in inodes}
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        try:
            if os.getpgid(pid) != pgid:
                continue
        except (OSError, ProcessLookupError):
            continue
        try:
            fds = list((entry / "fd").iterdir())
        except OSError:
            continue
        for fd in fds:
            try:
                target = os.readlink(fd)
            except OSError:
                continue
            if target in targets:
                return True
    return False


def _assert_listener_owned(
    process: subprocess.Popen,
    port: int,
    label: str,
    *,
    timeout: float = 20.0,
) -> None:
    """Prove the listening socket on ``port`` belongs to our process group.

    The ``:0`` probe socket is released before spawn, so a tiny race window
    remains. This guard is the fail-closed backstop: if a foreign service owns
    the port, or our process cannot bind it, ownership is never assumed and the
    caller stops the process instead of adopting the unknown listener.
    """
    deadline = time.monotonic() + timeout
    last_state = f"port {port} did not enter LISTEN"
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(
                f"{label} exited before owning port {port} "
                f"(code {process.returncode})"
            )
        inodes = _listening_socket_inodes(port)
        if inodes:
            if _process_group_owns_socket(process.pid, inodes):
                return
            last_state = (
                f"port {port} is listening but not owned by process group "
                f"{process.pid}"
            )
        time.sleep(0.1)
    raise RuntimeError(f"{label} listener ownership could not be proven: {last_state}")


def _http_get(url: str, timeout: float = 2.0) -> tuple[int, bytes, dict[str, str]]:
    import urllib.error
    import urllib.request

    request = urllib.request.Request(url, headers={"Accept": "*/*"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read(), dict(response.headers)
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read(), dict(exc.headers)


def _wait_http(url: str, *, timeout: float, process: subprocess.Popen, label: str) -> None:
    deadline = time.monotonic() + timeout
    last_error = ""
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"{label} exited early with code {process.returncode}")
        try:
            status, body, _headers = _http_get(url)
            if status < 500 and body:
                return
            last_error = f"status {status}"
        except Exception as exc:  # noqa: BLE001 - startup probe
            last_error = str(exc)
        time.sleep(0.15)
    raise RuntimeError(f"{label} did not become ready at {url}: {last_error}")


def _spawn(command: list[str], *, cwd: Path, env: dict[str, str], log_path: Path, label: str) -> subprocess.Popen:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    handle = log_path.open("wb")
    process = subprocess.Popen(
        command,
        cwd=cwd,
        env=env,
        stdout=handle,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    handle.close()
    _STARTED_PROCESSES.append(process)
    print(f"[a08] started {label} pid={process.pid} log={log_path}", flush=True)
    return process


def _assert_owned(process: subprocess.Popen, needle: str, label: str) -> None:
    """Verify the process we just spawned is the one holding the endpoint.

    The PID was created by this script and the command line must contain the
    endpoint or project marker we intended. A process that fails this check is
    stopped; the harness never reuses an unknown service on an occupied port.
    """
    deadline = time.monotonic() + 3
    last_error = ""
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(
                f"{label} exited immediately with code {process.returncode}"
            )
        try:
            raw = Path(f"/proc/{process.pid}/cmdline").read_bytes()
        except OSError as exc:
            last_error = str(exc)
            raw = b""
        cmdline = raw.replace(b"\x00", b" ").decode("utf-8", "replace")
        if needle in cmdline:
            return
        time.sleep(0.05)
    raise RuntimeError(
        f"{label} pid={process.pid} does not own endpoint marker {needle!r}"
        + (f" ({last_error})" if last_error else "")
    )


def _stop_process(process: subprocess.Popen | None, label: str) -> None:
    if process is None or process.poll() is not None:
        return
    try:
        os.killpg(os.getpgid(process.pid), signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        process.wait(timeout=8)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(os.getpgid(process.pid), signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait(timeout=5)
    print(f"[a08] stopped {label} pid={process.pid}", flush=True)


def _discard_process(process: subprocess.Popen) -> None:
    try:
        _STARTED_PROCESSES.remove(process)
    except ValueError:
        pass


def _cleanup_all() -> None:
    for process in reversed(_STARTED_PROCESSES):
        _stop_process(process, "owned-process")
    _STARTED_PROCESSES.clear()


def _install_cleanup_traps() -> None:
    atexit.register(_cleanup_all)

    def _handler(signum, _frame):
        _cleanup_all()
        raise SystemExit(128 + signum)

    for signum in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(signum, _handler)
        except ValueError:  # pragma: no cover - non-main thread
            pass


# ---------------------------------------------------------------------------
# Server startup and identity
# ---------------------------------------------------------------------------


def start_api(profile: Profile, evidence_dir: Path) -> None:
    profile.api_port = _free_port()
    _claim_port(profile.api_port, f"{profile.name} API")
    env = _clean_env(profile, "valid")
    env["A08_API_PORT"] = str(profile.api_port)
    env["TRIANGULATE_OUTPUT_ROOT"] = str(profile.output)
    command = [
        "uv",
        "run",
        "--project",
        str(REPO_ROOT),
        "--no-sync",
        "--offline",
        "python",
        "-m",
        "uvicorn",
        "src.http.app:app",
        "--host",
        "127.0.0.1",
        "--port",
        str(profile.api_port),
        "--log-level",
        "warning",
    ]
    # Pre-spawn check is deliberately adjacent to the spawn. The residual
    # window (probe close -> bind) is closed fail-closed by the listener
    # ownership guard immediately below, never by adopting the port.
    _claim_port(profile.api_port, f"{profile.name} API")
    profile.api_process = _spawn(
        command,
        cwd=profile.root,
        env=env,
        log_path=evidence_dir / "logs" / f"{profile.name}-api.log",
        label=f"{profile.name}-api",
    )
    try:
        _assert_owned(
            profile.api_process, f"{profile.api_port}", f"{profile.name} API"
        )
        _assert_listener_owned(
            profile.api_process, profile.api_port, f"{profile.name} API"
        )
    except Exception:
        _stop_process(profile.api_process, f"{profile.name}-api")
        _discard_process(profile.api_process)
        profile.api_process = None
        raise
    _wait_http(
        f"http://127.0.0.1:{profile.api_port}/health",
        timeout=45,
        process=profile.api_process,
        label=f"{profile.name} API",
    )


def start_vite(profile: Profile, evidence_dir: Path) -> None:
    profile.vite_port = _free_port()
    _claim_port(profile.vite_port, f"{profile.name} Vite")
    env = _clean_env(profile, "valid")
    base = f"http://127.0.0.1:{profile.vite_port}"
    # A configured same-origin API base keeps Vite's proxy in front of the API
    # and disables the bundled static-fixture fallback. The proxy target is the
    # only override the Vite config needs.
    env["VITE_API_BASE_URL"] = base
    env["VITE_API_PROXY_TARGET"] = f"http://127.0.0.1:{profile.api_port}"
    command = [
        "npm",
        "run",
        "dev",
        "--",
        "--host",
        "127.0.0.1",
        "--port",
        str(profile.vite_port),
        "--strictPort",
    ]
    # Same fail-closed sequence as the API server.
    _claim_port(profile.vite_port, f"{profile.name} Vite")
    profile.vite_process = _spawn(
        command,
        cwd=REPO_ROOT / "frontend",
        env=env,
        log_path=evidence_dir / "logs" / f"{profile.name}-vite.log",
        label=f"{profile.name}-vite",
    )
    try:
        _assert_owned(
            profile.vite_process, f"{profile.vite_port}", f"{profile.name} Vite"
        )
        _assert_listener_owned(
            profile.vite_process, profile.vite_port, f"{profile.name} Vite"
        )
    except Exception:
        _stop_process(profile.vite_process, f"{profile.name}-vite")
        _discard_process(profile.vite_process)
        profile.vite_process = None
        raise
    _wait_http(
        f"http://127.0.0.1:{profile.vite_port}/",
        timeout=60,
        process=profile.vite_process,
        label=f"{profile.name} Vite",
    )


def _api_json(profile: Profile, path: str) -> Any:
    status, body, _headers = _http_get(f"http://127.0.0.1:{profile.api_port}{path}")
    if status != 200:
        raise RuntimeError(f"API {path} returned {status}: {body[:200]!r}")
    try:
        return json.loads(body)
    except ValueError as exc:
        raise RuntimeError(f"API {path} returned non-JSON bytes") from exc


def _api_bytes(profile: Profile, path: str) -> tuple[int, bytes, dict[str, str]]:
    return _http_get(f"http://127.0.0.1:{profile.api_port}{path}")


def verify_identity(profile: Profile) -> dict[str, Any]:
    """Check the seeded case identity against SQLite and the API before browser."""
    case_row = _case_row(profile)
    if case_row["query"] != profile.query:
        raise RuntimeError(
            f"{profile.name}: API/SQLite query mismatch {case_row['query']!r}"
        )
    listing = _api_json(profile, "/api/cases")
    visible = [item for item in listing if item.get("id") == profile.case]
    if len(visible) != 1:
        raise RuntimeError(
            f"{profile.name}: case {profile.case} is not uniquely visible to the API"
        )
    if visible[0].get("query") != profile.query:
        raise RuntimeError(f"{profile.name}: API case query does not match the seed")
    detail = _api_json(profile, f"/api/cases/{profile.case}")
    if detail["case"]["id"] != profile.case:
        raise RuntimeError(f"{profile.name}: case detail identity mismatch")
    runs = _api_json(profile, f"/api/cases/{profile.case}/investigation-runs?limit=50")
    api_ids = {item["id"] for item in runs["items"]}
    db_ids = {row["id"] for row in _run_rows(profile)}
    if api_ids != db_ids:
        raise RuntimeError(
            f"{profile.name}: API/SQLite run identity mismatch "
            f"api={sorted(api_ids)} db={sorted(db_ids)}"
        )
    report = _api_json(profile, f"/api/cases/{profile.case}/report")
    return {
        "caseId": profile.case,
        "query": profile.query,
        "articleCount": detail["case"]["counts"]["articles"],
        "runIds": sorted(api_ids),
        "reportGeneratingRunId": report.get("generatingRunId"),
        "reportStatus": report.get("status"),
        "baseUrl": profile.base_url,
        "apiPort": profile.api_port,
        "vitePort": profile.vite_port,
    }


# ---------------------------------------------------------------------------
# Profile journeys
# ---------------------------------------------------------------------------


def _assert(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def _expected_scope_ids(profile: Profile, planned_urls: list[str]) -> list[str]:
    """Ordered article IDs for the URLs, as the TRIAGE selector would order them."""
    with _connect(profile) as connection:
        rows = connection.execute(
            "SELECT id, url FROM case_articles WHERE case_id = ?",
            (profile.case,),
        ).fetchall()
    by_url = {row["url"]: row["id"] for row in rows}
    return [by_url[url] for url in planned_urls]


def seed_cli_profile(profile: Profile, evidence_dir: Path) -> dict[str, Any]:
    profile.prepare()
    write_topics(profile, max_articles=2)
    service, case = seed_initial_run(profile, max_articles=3)
    _report_document(profile)
    initial_run_id = max(_run_rows(profile), key=lambda row: row["sequence"])["id"]
    initial_artifacts = _artifact_evidence(profile, initial_run_id)
    initial_markdown_sha = initial_artifacts["report_markdown"]["sha256"]
    initial_scope = _run_rows(profile)[-1]["coverageDetails"].get("articleScope")
    _dispose_database()

    failed = run_cli(profile, ["run-pipeline", "--json"], scenario="fail-investigate")
    _assert(failed["exitCode"] == 1, f"CLI failure exit code was {failed['exitCode']}")
    try:
        summary = json.loads(failed["stdout"].strip().splitlines()[-1])
    except (IndexError, ValueError) as exc:
        raise RuntimeError("CLI did not emit a JSON summary on stdout") from exc
    _assert(summary["outcome"] == "failed", f"CLI outcome was {summary['outcome']!r}")
    _assert(summary["exitCode"] == 1, "CLI JSON exitCode was not 1")
    topic = summary["topics"][0]
    _assert(topic["outcome"] == "failed", "CLI topic outcome was not failed")
    _assert(topic["runStatus"] == "failed", "CLI topic run status was not failed")

    runs_after_failure = _run_rows(profile)
    _assert(len(runs_after_failure) == 2, "Failing CLI invocation did not persist one run")
    failed_run = runs_after_failure[-1]
    _assert(failed_run["status"] == "failed", "Persisted run status was not failed")
    _assert((failed_run["error"] or {}).get("stage") == "INVESTIGATE", "Failed stage mismatch")
    _assert(profile.case in failed["stdout"] or topic["caseId"] == profile.case, "CLI case id mismatch")
    _assert(topic["runId"] == failed_run["id"], "CLI run id does not name the persisted run")

    after_failure_report = _report_document(profile)
    _assert(
        after_failure_report["generatingRunId"] == initial_run_id,
        "A failed invocation replaced the prior report pointer",
    )
    after_failure_artifacts = _artifact_evidence(profile, initial_run_id)
    _assert(
        after_failure_artifacts["report_markdown"]["sha256"] == initial_markdown_sha,
        "Prior report bytes changed after the failed invocation",
    )

    resumed = run_cli(
        profile,
        ["case", "rerun", profile.case, "--resume"],
        scenario="valid",
    )
    _assert(resumed["exitCode"] == 0, f"Resume exit code was {resumed['exitCode']}")
    _assert("Intent: resume" in resumed["stdout"], "Resume did not print its intent")
    _assert("effective: INVESTIGATE" in resumed["stdout"], "Resume effective stage mismatch")
    _assert("scope: 2" in resumed["stdout"], "Resume scope was not preserved at 2")
    _assert(
        "Exact article content could not be proven" not in resumed["stdout"],
        "Resume reported unproven content",
    )

    runs_after_resume = _run_rows(profile)
    _assert(len(runs_after_resume) == 3, "Resume did not create one grouped run")
    resumed_run = runs_after_resume[-1]
    _assert(resumed_run["status"] == "succeeded", "Resumed run did not succeed")
    scope = resumed_run["coverageDetails"].get("articleScope") or {}
    planned_urls = [ARTICLES[0]["url"], ARTICLES[1]["url"]]
    expected_ids = _expected_scope_ids(profile, planned_urls)
    _assert(scope.get("selectedCount") == 2, "Resumed scope count changed")
    _assert(scope.get("plannedArticleIds") == expected_ids, "Resumed ordered scope changed")
    _assert(scope.get("exactContent") is True, "Resumed scope did not prove exact content")
    _assert(not scope.get("mismatchedArticleIds"), "Resumed scope has mismatched ids")
    _assert(not scope.get("missingArticleIds"), "Resumed scope has missing ids")
    _assert(_case_article_count(profile) == 3, "Stored article count changed")
    _assert(
        _run_artifact_event_count(profile, resumed_run["id"]) == 2,
        "Resume did not analyse exactly the preserved scope",
    )
    _assert(
        resumed_run["coverageDetails"].get("intent") == "resume",
        "Resumed run intent is not resume",
    )
    _assert(
        resumed_run["coverageDetails"].get("effectiveStartStage") == "INVESTIGATE",
        "Resumed run effective stage is not INVESTIGATE",
    )

    resumed_report = _report_document(profile)
    _assert(
        resumed_report["generatingRunId"] == resumed_run["id"],
        "Resumed run did not publish its own report",
    )
    resumed_artifacts = _artifact_evidence(profile, resumed_run["id"])
    initial_artifacts_after = _artifact_evidence(profile, initial_run_id)
    _assert(
        initial_artifacts_after["report_markdown"]["sha256"] == initial_markdown_sha,
        "The initial run's frozen report bytes changed after resume",
    )
    cli_case_row = _case_row(profile)
    _dispose_database()

    return {
        "profile": "cli",
        "case": {
            "id": profile.case,
            "query": profile.query,
            "storedArticleCount": _case_article_count(profile),
        },
        "cliFailure": {
            "args": failed["args"],
            "exitCode": failed["exitCode"],
            "json": summary,
            "durationSeconds": failed["durationSeconds"],
            "stdoutBytes": len(failed["stdout"]),
            "stderrBytes": len(failed["stderr"]),
        },
        "resume": {
            "args": resumed["args"],
            "exitCode": resumed["exitCode"],
            "stdout": resumed["stdout"].strip().splitlines()[-4:],
            "durationSeconds": resumed["durationSeconds"],
        },
        "initialRun": {
            "id": initial_run_id,
            "reportMarkdownSha256": initial_markdown_sha,
            "scopeCount": (initial_scope or {}).get("selectedCount"),
        },
        "failedRun": {
            "id": failed_run["id"],
            "status": failed_run["status"],
            "failedStage": (failed_run["error"] or {}).get("stage"),
            "scopeCount": (failed_run["coverageDetails"].get("articleScope") or {}).get("selectedCount"),
            "reportGeneratingRunIdAfterFailure": after_failure_report["generatingRunId"],
            "priorReportSha256AfterFailure": after_failure_artifacts["report_markdown"]["sha256"],
        },
        "resumedRun": {
            "id": resumed_run["id"],
            "status": resumed_run["status"],
            "intent": resumed_run["coverageDetails"].get("intent"),
            "effectiveStartStage": resumed_run["coverageDetails"].get("effectiveStartStage"),
            "scopeCount": scope.get("selectedCount"),
            "plannedArticleIds": scope.get("plannedArticleIds"),
            "exactContent": scope.get("exactContent"),
            "analysedEventCount": _run_artifact_event_count(profile, resumed_run["id"]),
            "reportMarkdownSha256": resumed_artifacts["report_markdown"]["sha256"],
        },
        "report": {
            "generatingRunId": resumed_report["generatingRunId"],
            "markdownSha256": resumed_artifacts["report_markdown"]["sha256"],
            "manifestSha256": resumed_artifacts["execution_manifest"]["sha256"],
            "artifacts": resumed_artifacts,
        },
        "caseStatusAfterResume": cli_case_row["status"],
    }


def seed_main_profile(profile: Profile, evidence_dir: Path) -> dict[str, Any]:
    profile.prepare()
    write_topics(profile, max_articles=2)
    service, case = seed_initial_run(profile, max_articles=3)
    initial_runs = _run_rows(profile)
    initial_run = initial_runs[-1]
    initial_artifacts = _artifact_evidence(profile, initial_run["id"])
    _dispose_database()

    failed = run_cli(profile, ["run-pipeline", "--json"], scenario="fail-investigate")
    _assert(failed["exitCode"] == 1, "Main profile failing CLI did not exit 1")
    failed_run = _run_rows(profile)[-1]
    _assert(failed_run["status"] == "failed", "Main profile failing run was not persisted")

    resumed = run_cli(
        profile,
        ["case", "rerun", profile.case, "--resume"],
        scenario="valid",
    )
    _assert(resumed["exitCode"] == 0, "Main profile resume did not exit 0")
    runs = _run_rows(profile)
    _assert(len(runs) == 3, "Main profile run count is not three")
    resumed_run = runs[-1]
    _assert(resumed_run["status"] == "succeeded", "Main profile resume did not succeed")
    scope = resumed_run["coverageDetails"].get("articleScope") or {}
    _assert(scope.get("selectedCount") == 2, "Main profile resume scope is not two")
    _assert(scope.get("exactContent") is True, "Main profile resume content is not exact")
    _assert(_case_article_count(profile) == 3, "Main profile stored article count is not three")

    conflict = _apply_conflicting_raw_relation(profile)
    _assert(conflict["rawRelation"] != conflict["effectiveRelation"], "No raw/effective conflict seeded")

    resumed_artifacts = _artifact_evidence(profile, resumed_run["id"])
    initial_artifacts_after = _artifact_evidence(profile, initial_run["id"])
    report_doc = _report_document(profile)
    _assert(
        report_doc["generatingRunId"] == resumed_run["id"],
        "Main profile current report is not the resumed run",
    )
    _assert(
        initial_artifacts_after["report_markdown"]["sha256"]
        == initial_artifacts["report_markdown"]["sha256"],
        "Main profile initial frozen report changed",
    )
    _assert(
        resumed_artifacts["report_markdown"]["sha256"]
        != initial_artifacts["report_markdown"]["sha256"],
        "Main profile report versions are identical",
    )
    case_row = _case_row(profile)
    stored_article_ids = _case_article_ids_ordered(profile)
    _dispose_database()

    return {
        "profile": "main",
        "case": {
            "id": profile.case,
            "query": profile.query,
            "storedArticleCount": 3,
            "status": case_row["status"],
        },
        "initialRun": {
            "id": initial_run["id"],
            "sequence": initial_run["sequence"],
            "status": initial_run["status"],
            "artifactMarkdownSha256": initial_artifacts["report_markdown"]["sha256"],
            "artifactManifestSha256": initial_artifacts["execution_manifest"]["sha256"],
        },
        "failedRun": {
            "id": failed_run["id"],
            "sequence": failed_run["sequence"],
            "status": failed_run["status"],
            "failedStage": (failed_run["error"] or {}).get("stage"),
        },
        "resumedRun": {
            "id": resumed_run["id"],
            "sequence": resumed_run["sequence"],
            "status": resumed_run["status"],
            "intent": resumed_run["coverageDetails"].get("intent"),
            "effectiveStartStage": resumed_run["coverageDetails"].get("effectiveStartStage"),
            "scopeCount": scope.get("selectedCount"),
            "plannedArticleIds": scope.get("plannedArticleIds"),
            "exactContent": scope.get("exactContent"),
            "analysedEventCount": _run_artifact_event_count(profile, resumed_run["id"]),
        },
        "currentReport": {
            "generatingRunId": report_doc["generatingRunId"],
            "markdownSha256": resumed_artifacts["report_markdown"]["sha256"],
            "manifestSha256": resumed_artifacts["execution_manifest"]["sha256"],
            "artifacts": resumed_artifacts,
        },
        "frozenReport": {
            "runId": initial_run["id"],
            "markdownSha256": initial_artifacts["report_markdown"]["sha256"],
            "manifestSha256": initial_artifacts["execution_manifest"]["sha256"],
            "artifacts": initial_artifacts_after,
        },
        "scope": {
            "storedArticleIds": stored_article_ids,
            "plannedArticleIds": scope.get("plannedArticleIds"),
        },
        "rawEffectiveConflict": conflict,
        "cliFailure": {
            "exitCode": failed["exitCode"],
            "args": failed["args"],
        },
    }


def seed_quality_profile(profile: Profile, evidence_dir: Path) -> dict[str, Any]:
    profile.prepare()
    write_topics(profile, max_articles=3)
    service, case = seed_initial_run(profile, max_articles=3, scenario="degraded")
    initial_runs = _run_rows(profile)
    initial_run = initial_runs[-1]
    _assert(initial_run["status"] == "succeeded", "Quality profile initial run failed")
    initial_analysis = initial_run["coverageDetails"].get("analysis") or {}
    _assert(initial_analysis.get("coverage") == "partial", "Quality initial analysis is not partial")
    _assert(bool(initial_analysis.get("notice")), "Quality initial analysis has no notice")
    initial_artifacts = _artifact_evidence(profile, initial_run["id"])
    initial_report = _report_document(profile)
    _assert(initial_report["generatingRunId"] == initial_run["id"], "Quality report provenance mismatch")

    # A fresh recompute whose extraction is entirely unusable must withhold
    # publication and leave the previous report in place.
    from src.cases.service import CaseStageName

    service.ai_workflow.process_article = _async_none  # type: ignore[method-assign]
    import asyncio

    with _profile_cwd(profile):
        asyncio.run(
            service.rerun_case(
                profile.case,
                start_stage=CaseStageName.RETRIEVE,
                output_dir=Path("output"),
            )
        )
    _dispose_database()
    runs = _run_rows(profile)
    _assert(len(runs) == 2, "Quality profile did not record a withheld second run")
    withheld = runs[-1]
    withheld_analysis = withheld["coverageDetails"].get("analysis") or {}
    _assert(withheld["status"] == "failed", "Withheld run is not FAILED")
    _assert((withheld["error"] or {}).get("reasonCode") == "no_usable_analysis", "Withheld reason code mismatch")
    _assert(withheld_analysis.get("coverage") == "none", "Withheld analysis coverage is not none")
    _assert(withheld_analysis.get("withheld") is True, "Withheld analysis is not marked withheld")
    _assert(withheld["resultSnapshotId"] is None, "Withheld run published a snapshot")
    after_withhold_report = _report_document(profile)
    _assert(
        after_withhold_report["generatingRunId"] == initial_run["id"],
        "Withheld run replaced the prior report",
    )
    after_withhold_artifacts = _artifact_evidence(profile, initial_run["id"])
    _assert(
        after_withhold_artifacts["report_markdown"]["sha256"]
        == initial_artifacts["report_markdown"]["sha256"],
        "Withheld run changed the prior report bytes",
    )
    _dispose_database()
    return {
        "profile": "quality",
        "case": {
            "id": profile.case,
            "query": profile.query,
            "status": _case_row(profile)["status"],
        },
        "publishedRun": {
            "id": initial_run["id"],
            "sequence": initial_run["sequence"],
            "status": initial_run["status"],
            "analysisCoverage": initial_analysis.get("coverage"),
            "analysisNotice": initial_analysis.get("notice"),
            "analysisCounts": initial_analysis.get("counts"),
            "reportMarkdownSha256": initial_artifacts["report_markdown"]["sha256"],
            "artifacts": after_withhold_artifacts,
        },
        "withheldRun": {
            "id": withheld["id"],
            "sequence": withheld["sequence"],
            "status": withheld["status"],
            "reasonCode": (withheld["error"] or {}).get("reasonCode"),
            "analysisCoverage": withheld_analysis.get("coverage"),
            "withheld": withheld_analysis.get("withheld"),
            "resultSnapshotId": withheld["resultSnapshotId"],
            "artifacts": [],
        },
        "currentReport": {
            "generatingRunId": after_withhold_report["generatingRunId"],
            "markdownSha256": after_withhold_artifacts["report_markdown"]["sha256"],
        },
    }


async def _async_none(article: dict[str, Any]) -> None:
    del article
    return None


# ---------------------------------------------------------------------------
# Playwright
# ---------------------------------------------------------------------------


def run_playwright(profiles: list[Profile], evidence_dir: Path) -> dict[str, Any]:
    env = os.environ.copy()
    env.update(
        {
            "A08_JOURNEY_FILE": str(evidence_dir / "journey.json"),
            "A08_PLAYWRIGHT_OUTPUT": str(evidence_dir / "playwright"),
            "UV_OFFLINE": "1",
        }
    )
    for profile in profiles:
        env[f"A08_{profile.name.upper()}_BASE_URL"] = profile.base_url
    # Never let a stale inherited API base leak into the Vite/Playwright run.
    env.pop("VITE_API_BASE_URL", None)
    command = [
        "npx",
        "--no-install",
        "playwright",
        "test",
        "--config",
        "playwright.seeded.config.ts",
    ]
    started = time.monotonic()
    completed = subprocess.run(
        command,
        cwd=REPO_ROOT / "frontend",
        env=env,
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    return {
        "command": "npx --no-install playwright test --config playwright.seeded.config.ts",
        "exitCode": completed.returncode,
        "durationSeconds": round(time.monotonic() - started, 3),
        "stdout": completed.stdout,
        "stderr": completed.stderr,
    }


# ---------------------------------------------------------------------------
# Orchestration
# ---------------------------------------------------------------------------


#: Directories that are never a disposable evidence target. A subdirectory
#: below one of these is allowed; the root itself is not.
_NON_DISPOSABLE_ROOTS = {
    Path("/").resolve(),
    Path("/home").resolve(),
    Path.home().resolve(),
    Path("/tmp").resolve(),
    Path("/var/tmp").resolve(),
}


def resolve_evidence_dir(raw: str | Path) -> Path:
    """Resolve and validate the disposable evidence directory.

    Evidence, SQLite files, logs and browser artifacts must never land in the
    tracked tree. This resolves symlinks first, then rejects any target that is
    inside the checkout, contains the checkout, is a git checkout itself, or is
    a system/home/temp root rather than a disposable subdirectory.
    """
    try:
        resolved = Path(raw).expanduser().resolve()
    except OSError as exc:
        raise RuntimeError(f"Evidence directory cannot be resolved: {exc}") from exc
    repo = REPO_ROOT.resolve()
    if resolved == repo or resolved.is_relative_to(repo):
        raise RuntimeError(
            "A08 evidence directory must be outside the checkout; "
            f"refusing {resolved}"
        )
    if repo.is_relative_to(resolved):
        raise RuntimeError(
            "A08 evidence directory must not contain the checkout; "
            f"refusing {resolved}"
        )
    if resolved in _NON_DISPOSABLE_ROOTS:
        raise RuntimeError(
            "A08 evidence directory must be a disposable subdirectory, not "
            f"{resolved}"
        )
    if resolved.exists() and (resolved / ".git").exists():
        raise RuntimeError(
            "A08 evidence directory must not be another git checkout; "
            f"refusing {resolved}"
        )
    return resolved


def _write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def run_journey(evidence_dir: Path, *, skip_playwright: bool = False) -> int:
    evidence_dir = resolve_evidence_dir(evidence_dir)
    evidence_dir.mkdir(parents=True, exist_ok=True)
    _install_cleanup_traps()
    runtime_root = evidence_dir / "runtime"
    if runtime_root.exists():
        try:
            shutil.rmtree(runtime_root)
        except OSError as exc:
            raise RuntimeError(f"Stale runtime root cannot be removed: {exc}") from exc
    runtime_root.mkdir(parents=True)

    profiles = {
        name: Profile(
            name=name,
            root=runtime_root / name,
            database=runtime_root / name / "triangulate.db",
            output=runtime_root / name / "output",
            query=PROFILE_QUERIES[name],
        )
        for name in PROFILE_NAMES
    }

    journey: dict[str, Any] = {
        "generatedAt": datetime.now(UTC).isoformat(),
        "candidate": _candidate_identity(),
        "runtimeRootSanitized": "runtime/<profile>",
        "profiles": {},
    }

    try:
        print("[a08] seeding cli profile", flush=True)
        journey["profiles"]["cli"] = seed_cli_profile(profiles["cli"], evidence_dir)
        print("[a08] seeding main profile", flush=True)
        journey["profiles"]["main"] = seed_main_profile(profiles["main"], evidence_dir)
        print("[a08] seeding quality profile", flush=True)
        journey["profiles"]["quality"] = seed_quality_profile(profiles["quality"], evidence_dir)

        # Private absolute tokens used to prove that neither an HTTP header nor
        # a served report body leaks the disposable operator root. They live in
        # this private evidence file only, never in the repository.
        for profile in profiles.values():
            journey["profiles"][profile.name]["leakTokens"] = [
                str(evidence_dir),
                str(profile.root),
                str(profile.output),
                str(profile.database),
            ]

        if skip_playwright:
            journey["playwright"] = {"skipped": True}
        else:
            print("[a08] starting owned API/Vite pairs", flush=True)
            for profile in profiles.values():
                start_api(profile, evidence_dir)
                start_vite(profile, evidence_dir)

            journey["identity"] = {
                name: verify_identity(profile) for name, profile in profiles.items()
            }

            # Identity is checked before the browser suite is written or run.
            (evidence_dir / "journey.json").write_text(
                json.dumps(journey, indent=2, sort_keys=True) + "\n",
                encoding="utf-8",
            )
            print("[a08] running seeded Playwright journey", flush=True)
            playwright = run_playwright(list(profiles.values()), evidence_dir)
            journey["playwright"] = playwright
            _write_text(evidence_dir / "playwright-output.txt", playwright["stdout"] + playwright["stderr"])
            if playwright["exitCode"] != 0:
                raise RuntimeError(
                    f"Seeded Playwright journey failed with exit code {playwright['exitCode']}"
                )
    finally:
        _cleanup_all()

    journey["completedAt"] = datetime.now(UTC).isoformat()
    (evidence_dir / "journey.json").write_text(
        json.dumps(journey, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    _write_text(
        evidence_dir / "summary.txt",
        _summary_text(journey, evidence_dir),
    )
    print(f"[a08] evidence: {evidence_dir}", flush=True)
    return 0


def _candidate_identity() -> dict[str, Any]:
    def git(*args: str) -> str:
        try:
            return subprocess.check_output(
                ["git", *args], cwd=REPO_ROOT, text=True, stderr=subprocess.DEVNULL
            ).strip()
        except Exception:
            return "unavailable"

    status = git("status", "--porcelain")
    return {
        "sha": git("rev-parse", "HEAD"),
        "branch": git("branch", "--show-current"),
        "dirtyFileCount": len([line for line in status.splitlines() if line.strip()]),
        "diffStat": git("diff", "--stat").splitlines()[-1:] or [],
    }


def _summary_text(journey: dict[str, Any], evidence_dir: Path) -> str:
    lines = [
        "A08 seeded integration journey (local, disposable).",
        f"Evidence: {evidence_dir}",
        f"Candidate: {journey['candidate'].get('sha')} (dirty files: {journey['candidate'].get('dirtyFileCount')})",
        "No CI workflow was added; no commit, push, deploy, release or provider call was made.",
        "",
    ]
    for name in PROFILE_NAMES:
        profile = journey["profiles"].get(name, {})
        lines.append(f"[{name}] case={profile.get('case', {}).get('id')} query={profile.get('case', {}).get('query')}")
    if "identity" in journey:
        for name, identity in journey["identity"].items():
            lines.append(
                f"[{name}] identity ok: runs={len(identity['runIds'])} "
                f"report={identity['reportGeneratingRunId']} base={identity['baseUrl']}"
            )
    playwright = journey.get("playwright", {})
    lines.append(
        "playwright: "
        + ("skipped" if playwright.get("skipped") else f"exit={playwright.get('exitCode')} duration={playwright.get('durationSeconds')}s")
    )
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command")
    run_parser = subparsers.add_parser("run", help="Seed, verify and run the browser journey")
    run_parser.add_argument(
        "--evidence-dir",
        type=Path,
        default=Path(os.environ.get("A08_EVIDENCE_DIR", "/tmp/a08-seeded-journey")),
        help="Evidence directory outside the repository",
    )
    run_parser.add_argument(
        "--skip-playwright",
        action="store_true",
        help="Seed and verify only (no servers or browser)",
    )
    cli_parser = subparsers.add_parser("invoke-cli", help=argparse.SUPPRESS)
    cli_parser.add_argument("--profile-dir", type=Path, required=True)
    cli_parser.add_argument("--scenario", required=True)
    cli_parser.add_argument("cli_args", nargs=argparse.REMAINDER)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command == "invoke-cli":
        cli_args = list(args.cli_args)
        if cli_args and cli_args[0] == "--":
            cli_args = cli_args[1:]
        return invoke_cli(args.profile_dir, args.scenario, cli_args)
    if args.command in (None, "run"):
        evidence_dir = getattr(args, "evidence_dir", Path("/tmp/a08-seeded-journey"))
        return run_journey(
            evidence_dir,
            skip_playwright=bool(getattr(args, "skip_playwright", False)),
        )
    parser.error(f"Unknown command {args.command!r}")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
