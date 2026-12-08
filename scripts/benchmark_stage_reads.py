"""A07 synthetic baseline-vs-candidate stage-read benchmark.

This measures **stage reads only** on a disposable synthetic SQLite database and
a disposable output tree. It is not a search-load benchmark, not a production
load, and not a provider/network measurement.

Baseline is the two Pipeline Monitor reads as they exist in the candidate tree:
``GET /api/cases/{case_id}`` (full case detail) and
``GET /api/cases/{case_id}/run-history`` (full detail construction + mapping).
Candidate is the additive bounded read:
``GET /api/cases/{case_id}/pipeline-status?limit=25&offset=0``.

Per sample it records wall-clock latency, response bytes, returned result counts
and the number of SELECT statements executed. Cold is the first request in a
fresh app instance; warm samples follow warm-up requests on the same client. No
budget is invented here: print the measured baseline and let the owner set a
budget from it.

Usage (from the repository root, no network):

    uv run python scripts/benchmark_stage_reads.py
    uv run python scripts/benchmark_stage_reads.py --attempts 18 450 --samples 50
    uv run python scripts/benchmark_stage_reads.py --json /tmp/a07-stage-reads.json
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import tempfile
import time
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.engine import Engine

if str(Path(__file__).resolve().parents[1]) not in sys.path:  # allow direct run
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.http.app import create_app  # noqa: E402
from src.storage import (  # noqa: E402
    CaseArticle,
    CaseStageName,
    CaseStageRun,
    CaseStatus,
    Claim,
    EvidenceItem,
    Event,
    InvestigationCoverage,
    InvestigationRun,
    InvestigationRunStatus,
    InvestigationRunTrigger,
    StageStatus,
    TopicCase,
    VerificationStatus,
    init_database,
)

CASE_ID = "case-a07-bench"
CASE_SLUG = "case-a07-bench"
STAGES = (
    CaseStageName.RETRIEVE,
    CaseStageName.TRIAGE,
    CaseStageName.INVESTIGATE,
    CaseStageName.ARBITRATE,
    CaseStageName.REPORT,
)
BASE_TIME = datetime(2026, 3, 1, 12, 0, tzinfo=UTC)


@dataclass
class Sample:
    case_size: int
    attempts: int
    mode: str
    phase: str
    samples: int
    p50_ms: float
    p95_ms: float
    max_ms: float
    payload_bytes: int
    result_count: int
    select_count: int


def build_fixture(
    db_path: Path,
    output_root: Path,
    attempts: int,
    *,
    events_count: int,
    claims_count: int,
    evidence_count: int,
    articles_count: int,
) -> None:
    """One case, one succeeded run, N stage rows, events/claims, 256 KiB report."""
    init_database(str(db_path))
    from src.storage import get_database

    run_dir = output_root / "cases" / CASE_SLUG / "runs" / "run-a07-bench"
    run_dir.mkdir(parents=True)
    markdown = ("# Synthetic A07 report\n\n" + ("Recorded paragraph. " * 13_000)).encode(
        "utf-8"
    )
    (run_dir / "topic_report.md").write_bytes(markdown)
    (run_dir / "manifest.json").write_text('{"synthetic": true}', encoding="utf-8")

    session = get_database().get_session_sync()
    try:
        session.add(
            TopicCase(
                id=CASE_ID,
                query="A07 synthetic stage-read benchmark",
                slug=CASE_SLUG,
                status=CaseStatus.REVIEW_READY,
                current_stage=CaseStageName.REPORT,
                report_path=str(run_dir / "topic_report.md"),
                latest_manifest_path=str(run_dir / "manifest.json"),
                metadata_json={},
            )
        )
        session.add(
            InvestigationRun(
                id="run-a07-bench",
                case_id=CASE_ID,
                sequence=1,
                trigger=InvestigationRunTrigger.INITIAL,
                parameter_snapshot={},
                status=InvestigationRunStatus.SUCCEEDED,
                coverage=InvestigationCoverage.COMPLETE_REQUESTED_SCOPE,
                coverage_details={},
            )
        )
        for index in range(attempts):
            stage = STAGES[index % len(STAGES)]
            session.add(
                CaseStageRun(
                    id=f"stage-a07-{index:05d}",
                    case_id=CASE_ID,
                    stage_name=stage,
                    status=(
                        StageStatus.FAILED if index % 9 == 0 else StageStatus.COMPLETED
                    ),
                    attempt=(index // len(STAGES)) + 1,
                    started_at=BASE_TIME + timedelta(minutes=index),
                    duration_ms=(index % 7) * 100,
                    investigation_run_id="run-a07-bench",
                    metrics_json={},
                )
            )
        for index in range(articles_count):
            session.add(
                CaseArticle(
                    id=f"article-a07-{index:04d}",
                    case_id=CASE_ID,
                    url=f"https://example.test/a07/{index}",
                    title=f"Synthetic article {index}",
                    source="Example",
                    relevance_score=0.5,
                    fingerprint=f"fingerprint-a07-{index}",
                    raw_payload={},
                    source_type="rss",
                    source_metadata={},
                )
            )
        for index in range(events_count):
            session.add(
                Event(
                    id=f"event-a07-{index:04d}",
                    timestamp=BASE_TIME + timedelta(hours=index),
                    title=f"Synthetic event {index}",
                    summary="Synthetic summary for stage-read measurement.",
                    verification_status=VerificationStatus.PROBABLE,
                    case_id=CASE_ID,
                    case_run_id=None,
                    investigation_run_id="run-a07-bench",
                )
            )
        for index in range(evidence_count):
            session.add(
                EvidenceItem(
                    id=f"evidence-a07-{index:04d}",
                    case_id=CASE_ID,
                    event_id=f"event-a07-{index % max(events_count, 1):04d}",
                    evidence_type="article",
                    source_type="rss",
                    title=f"Synthetic evidence {index}",
                    publisher="Example",
                    content="Synthetic evidence body for measurement.",
                    capture_metadata={},
                )
            )
        for index in range(claims_count):
            session.add(
                Claim(
                    id=f"claim-a07-{index:04d}",
                    event_id=f"event-a07-{index % max(events_count, 1):04d}",
                    claim_text=f"Synthetic claim {index} for stage-read measurement.",
                    verification_status=VerificationStatus.PROBABLE,
                    support_count=1,
                    oppose_count=0,
                    source_diversity_count=1,
                )
            )
        session.commit()
    finally:
        session.close()


class SelectCounter:
    """Count SELECT statements executed through any SQLAlchemy engine."""

    def __init__(self) -> None:
        self.count = 0

    def __enter__(self) -> "SelectCounter":
        def record(_conn, _cursor, statement, _params, _context, _many):
            if statement.lstrip().upper().startswith("SELECT"):
                self.count += 1

        self._listener = record
        event.listen(Engine, "before_cursor_execute", record)
        return self

    def __exit__(self, *_exc) -> None:
        event.remove(Engine, "before_cursor_execute", self._listener)


def make_client(db_path: Path, output_root: Path) -> TestClient:
    application = create_app()
    application.state.database_path = db_path
    application.state.output_root = output_root
    application.state.output_cwd = output_root.parent
    return TestClient(application)


def percentile(values: list[float], fraction: float) -> float:
    ordered = sorted(values)
    if not ordered:
        return 0.0
    index = min(len(ordered) - 1, max(0, int(round(fraction * (len(ordered) - 1)))))
    return ordered[index]


def measure(
    client: TestClient,
    *,
    urls: list[str],
    mode: str,
    phase: str,
    case_size: int,
    attempts: int,
    samples: int,
) -> Sample:
    durations: list[float] = []
    payload_bytes = 0
    result_count = 0
    select_count = 0
    for _ in range(samples):
        with SelectCounter() as counter:
            started = time.perf_counter()
            responses = [client.get(url) for url in urls]
            elapsed_ms = (time.perf_counter() - started) * 1000.0
        for response in responses:
            if response.status_code != 200:
                raise SystemExit(f"{mode} {urls} -> {response.status_code} {response.text}")
        durations.append(elapsed_ms)
        payload_bytes = sum(len(response.content) for response in responses)
        result_count = sum(
            len(response.json()) if isinstance(response.json(), list) else 1
            for response in responses
        )
        select_count = counter.count
    return Sample(
        case_size=case_size,
        attempts=attempts,
        mode=mode,
        phase=phase,
        samples=samples,
        p50_ms=round(statistics.median(durations), 2),
        p95_ms=round(percentile(durations, 0.95), 2),
        max_ms=round(max(durations), 2),
        payload_bytes=payload_bytes,
        result_count=result_count,
        select_count=select_count,
    )


def run_workload(
    attempts: int,
    samples: int,
    warmups: int,
    *,
    events_count: int,
    claims_count: int,
    evidence_count: int,
    articles_count: int,
) -> list[Sample]:
    with tempfile.TemporaryDirectory(prefix="a07-stage-reads-") as tmp:
        root = Path(tmp)
        db_path = root / "a07.sqlite3"
        output_root = root / "output"
        build_fixture(
            db_path,
            output_root,
            attempts,
            events_count=events_count,
            claims_count=claims_count,
            evidence_count=evidence_count,
            articles_count=articles_count,
        )

        baseline_urls = [
            f"/api/cases/{CASE_ID}",
            f"/api/cases/{CASE_ID}/run-history",
        ]
        candidate_url = (
            f"/api/cases/{CASE_ID}/pipeline-status?limit=25&offset=0"
        )
        results: list[Sample] = []

        baseline_client = make_client(db_path, output_root)
        first = time.perf_counter()
        cold_baseline = baseline_client.get(baseline_urls[0])
        cold_ms = (time.perf_counter() - first) * 1000.0
        if cold_baseline.status_code != 200:
            raise SystemExit(f"cold baseline failed: {cold_baseline.text}")
        results.append(
            Sample(
                case_size=1,
                attempts=attempts,
                mode="baseline",
                phase="cold",
                samples=1,
                p50_ms=round(cold_ms, 2),
                p95_ms=round(cold_ms, 2),
                max_ms=round(cold_ms, 2),
                payload_bytes=len(cold_baseline.content),
                result_count=1,
                select_count=0,
            )
        )
        for _ in range(warmups):
            baseline_client.get(baseline_urls[0])
            baseline_client.get(baseline_urls[1])
        results.append(
            measure(
                baseline_client,
                urls=baseline_urls,
                mode="baseline",
                phase="warm",
                case_size=1,
                attempts=attempts,
                samples=samples,
            )
        )

        candidate_client = make_client(db_path, output_root)
        first = time.perf_counter()
        cold_candidate = candidate_client.get(candidate_url)
        cold_ms = (time.perf_counter() - first) * 1000.0
        if cold_candidate.status_code != 200:
            raise SystemExit(f"cold candidate failed: {cold_candidate.text}")
        results.append(
            Sample(
                case_size=1,
                attempts=attempts,
                mode="candidate",
                phase="cold",
                samples=1,
                p50_ms=round(cold_ms, 2),
                p95_ms=round(cold_ms, 2),
                max_ms=round(cold_ms, 2),
                payload_bytes=len(cold_candidate.content),
                result_count=len(cold_candidate.json()["page"]["items"]),
                select_count=0,
            )
        )
        for _ in range(warmups):
            candidate_client.get(candidate_url)
        results.append(
            measure(
                candidate_client,
                urls=[candidate_url],
                mode="candidate",
                phase="warm",
                case_size=1,
                attempts=attempts,
                samples=samples,
            )
        )
        return results


def render(results: list[Sample]) -> None:
    print("A07 synthetic stage-read benchmark (synthetic DB/output; no network)")
    print(
        "Not a search-load benchmark and not a production-load claim. "
        "Budgets must be set from these measured baselines.\n"
    )
    header = (
        "attempts phase mode      samples    p50ms    p95ms    maxms"
        "  payloadB  results  selects"
    )
    print(header)
    for sample in results:
        print(
            f"{sample.attempts:>8} {sample.phase:<5} {sample.mode:<9} "
            f"{sample.samples:>7} {sample.p50_ms:>8.2f} {sample.p95_ms:>8.2f} "
            f"{sample.max_ms:>8.2f} {sample.payload_bytes:>9} "
            f"{sample.result_count:>8} {sample.select_count:>8}"
        )
    print(
        "\nNote: candidate selects include the read-only session's one schema-"
        "readiness SELECT; domain selects are 5."
    )
    print("\nWarm candidate/baseline ratios (same workload):")
    by_key = {(sample.attempts, sample.phase, sample.mode): sample for sample in results}
    for attempts in sorted({sample.attempts for sample in results}):
        baseline = by_key.get((attempts, "warm", "baseline"))
        candidate = by_key.get((attempts, "warm", "candidate"))
        if not baseline or not candidate:
            continue
        print(
            f"  {attempts:>4} attempts: "
            f"p95 x{candidate.p95_ms / max(baseline.p95_ms, 0.001):.2f}, "
            f"payload x{candidate.payload_bytes / max(baseline.payload_bytes, 1):.2f}, "
            f"selects {candidate.select_count} vs {baseline.select_count}"
        )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--attempts", type=int, nargs="+", default=[18, 450])
    parser.add_argument("--samples", type=int, default=30)
    parser.add_argument("--warmups", type=int, default=5)
    parser.add_argument("--events", type=int, default=20)
    parser.add_argument("--claims", type=int, default=100)
    parser.add_argument("--evidence", type=int, default=40)
    parser.add_argument("--articles", type=int, default=20)
    parser.add_argument("--json", type=Path, default=None)
    args = parser.parse_args()

    results: list[Sample] = []
    for attempts in args.attempts:
        if attempts < 1:
            raise SystemExit("--attempts must be positive")
        results.extend(
            run_workload(
                attempts,
                args.samples,
                args.warmups,
                events_count=args.events,
                claims_count=args.claims,
                evidence_count=args.evidence,
                articles_count=args.articles,
            )
        )
    render(results)
    if args.json:
        args.json.write_text(
            json.dumps([asdict(sample) for sample in results], indent=2),
            encoding="utf-8",
        )
        print(f"\nJSON written to {args.json}")


if __name__ == "__main__":
    main()
