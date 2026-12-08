"""Bounded pipeline-status projection (A07 Part A).

One narrow, read-only answer for the pipeline monitor's hot polling path: the
case pointer, a bounded page of recorded stage attempts, whole-case aggregates
and one honest latest-attempt summary per stage. It deliberately does **not**
build a case-detail payload, read a Markdown report, start a model/taxonomy or
touch a writer. The caller owns the session; this module never commits, rolls
back or closes it.

Ordering is deterministic (``started_at DESC, id DESC`` for the page). The
latest attempt for a stage is only claimed when every attempt for that stage has
a usable timestamp and the latest timestamp does not carry conflicting statuses
-- the same rule the browser's stage track already applies. Counts and durations
are whole-case aggregates, so a paged subset is never presented as a total.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import case as sql_case, func, select
from sqlalchemy.orm import Session

from src.cases.artifact_reader import read_report_provenance
from src.storage import CaseStageName, CaseStageRun, StageStatus, TopicCase

#: Configured workflow order, including the review stage the writer records.
STAGE_ORDER: tuple[CaseStageName, ...] = (
    CaseStageName.BOOTSTRAP,
    CaseStageName.RETRIEVE,
    CaseStageName.TRIAGE,
    CaseStageName.INVESTIGATE,
    CaseStageName.ARBITRATE,
    CaseStageName.REPORT,
    CaseStageName.REVIEW,
)
_STAGE_RANK = {stage: index for index, stage in enumerate(STAGE_ORDER)}
_STATUS_FIELDS = (
    ("success", StageStatus.COMPLETED),
    ("error", StageStatus.FAILED),
    ("running", StageStatus.RUNNING),
    ("pending", StageStatus.PENDING),
    ("skipped", StageStatus.SKIPPED),
)

REASON_MISSING_TIMESTAMP = "missing_timestamp"
REASON_CONFLICTING_TIE = "conflicting_tie"


def _iso(value: Any) -> str | None:
    if isinstance(value, datetime):
        return value.isoformat()
    if value is None:
        return None
    return str(value)


def _stage_value(value: Any) -> str:
    return getattr(value, "value", str(value))


def _as_int(value: Any) -> int:
    """Coerce one SQL aggregate value (int or NULL) to a bounded count."""
    return int(value) if isinstance(value, (int, float)) else 0


def _attempt(row: Any) -> dict[str, Any]:
    """Payload shape shared with the existing run-history mapper."""
    return {
        "id": row.id,
        "stage": _stage_value(row.stage_name),
        "model_used": row.model_used,
        "duration_ms": row.duration_ms,
        "status": _stage_value(row.status),
        "fallback_count": row.fallback_count or 0,
        "parse_failure_count": row.parse_failure_count or 0,
        "started_at": _iso(row.started_at),
        "error_message": row.error_message,
    }


def _page_columns():
    return (
        CaseStageRun.id,
        CaseStageRun.stage_name,
        CaseStageRun.status,
        CaseStageRun.started_at,
        CaseStageRun.duration_ms,
        CaseStageRun.model_used,
        CaseStageRun.fallback_count,
        CaseStageRun.parse_failure_count,
        CaseStageRun.error_message,
    )


def _stage_summaries(session: Session, case_id: str) -> list[dict[str, Any]]:
    """One latest-attempt summary per stage, independent of the page.

    ``dense_rank`` partitions by stage and orders by ``started_at`` descending,
    so every row tied at that stage's newest timestamp is returned. A missing
    timestamp or a conflicting status among those tied rows is reported as
    undeterminable rather than guessed from array order.
    """
    ranked = (
        select(
            *_page_columns(),
            func.count()
            .over(partition_by=CaseStageRun.stage_name)
            .label("attempts_total"),
            func.sum(
                sql_case((CaseStageRun.started_at.is_(None), 1), else_=0)
            )
            .over(partition_by=CaseStageRun.stage_name)
            .label("missing_times"),
            func.dense_rank()
            .over(
                partition_by=CaseStageRun.stage_name,
                order_by=CaseStageRun.started_at.desc(),
            )
            .label("time_rank"),
        )
        .where(CaseStageRun.case_id == case_id)
        .subquery()
    )
    rows = list(session.execute(select(ranked).where(ranked.c.time_rank == 1)))
    grouped: dict[str, list[Any]] = {}
    for row in rows:
        grouped.setdefault(_stage_value(row.stage_name), []).append(row)

    summaries = [
        summarise_stage_attempts(stage, candidates)
        for stage, candidates in grouped.items()
    ]
    summaries.sort(key=lambda item: _STAGE_RANK.get(item["stage"], len(STAGE_ORDER)))
    return summaries


def summarise_stage_attempts(
    stage: str, candidates: list[Any]
) -> dict[str, Any]:
    """One stage's latest attempt, or an explicit undeterminable reason.

    ``candidates`` are the rows tied at the stage's newest recorded timestamp.
    A missing timestamp anywhere in the stage, or conflicting statuses among the
    tied rows, makes the latest attempt undeterminable rather than guessed from
    array order. Exposed for focused unit tests of that rule.
    """
    if not candidates:
        raise ValueError("a stage summary needs at least one attempt")
    attempts_total = _as_int(candidates[0].attempts_total)
    missing_times = _as_int(candidates[0].missing_times)
    statuses = {_stage_value(item.status) for item in candidates}
    if missing_times:
        deterministic = False
        reason: str | None = REASON_MISSING_TIMESTAMP
    elif len(statuses) > 1:
        deterministic = False
        reason = REASON_CONFLICTING_TIE
    else:
        deterministic = True
        reason = None
    # Deterministic representative among tied newest rows.
    chosen = max(candidates, key=lambda item: str(item.id))
    return {
        "stage": stage,
        "attemptsTotal": attempts_total,
        "latest": _attempt(chosen),
        "latestDeterminable": deterministic,
        "latestReason": reason,
    }


def read_pipeline_status(
    session: Session, *, case_id: str, limit: int, offset: int
) -> dict[str, Any] | None:
    """Bounded pointer/page/aggregate projection, or ``None`` for no such case."""
    case = session.get(TopicCase, case_id)
    if case is None:
        return None

    # Pointer and attempts are read in one caller-owned transaction: both
    # describe the same observed state, labelled by this single observedAt.
    provenance = read_report_provenance(session, case)
    page_rows = list(
        session.execute(
            select(*_page_columns())
            .where(CaseStageRun.case_id == case_id)
            .order_by(
                CaseStageRun.started_at.desc(),
                CaseStageRun.id.desc(),
            )
            .offset(offset)
            .limit(limit)
        )
    )

    aggregate = session.execute(
        select(
            func.count(CaseStageRun.id),
            *(
                func.sum(sql_case((CaseStageRun.status == status, 1), else_=0))
                for _name, status in _STATUS_FIELDS
            ),
            func.sum(
                sql_case(
                    (
                        CaseStageRun.duration_ms.is_not(None)
                        & (CaseStageRun.duration_ms >= 0),
                        1,
                    ),
                    else_=0,
                )
            ),
            func.sum(
                sql_case(
                    (
                        CaseStageRun.duration_ms.is_not(None)
                        & (CaseStageRun.duration_ms >= 0),
                        CaseStageRun.duration_ms,
                    ),
                    else_=0,
                )
            ),
            func.max(CaseStageRun.started_at),
        ).where(CaseStageRun.case_id == case_id)
    ).one()

    counts = {"total": _as_int(aggregate[0])}
    total = counts["total"]
    for index, (name, _status) in enumerate(_STATUS_FIELDS, start=1):
        counts[name] = _as_int(aggregate[index])
    known_count = _as_int(aggregate[len(_STATUS_FIELDS) + 1])
    total_ms = _as_int(aggregate[len(_STATUS_FIELDS) + 2])
    latest_started_at = aggregate[len(_STATUS_FIELDS) + 3]

    return {
        "caseId": case.id,
        "observedAt": datetime.now(UTC).isoformat(),
        "pointer": {
            "currentStage": (
                case.current_stage.value if case.current_stage else None
            ),
            "status": case.status.value,
            "updatedAt": _iso(case.updated_at),
            "generatingRunId": provenance["generatingRunId"],
            "reportPublishedAt": provenance["publishedAt"],
        },
        "page": {
            "items": [_attempt(row) for row in page_rows],
            "total": total,
            "limit": limit,
            "offset": offset,
            "hasMore": offset + len(page_rows) < total,
        },
        "counts": counts,
        "stages": _stage_summaries(session, case_id),
        "duration": {
            "knownCount": known_count,
            "totalMs": total_ms,
            "averageMs": (total_ms / known_count) if known_count else None,
        },
        "observed": {"latestStartedAt": _iso(latest_started_at)},
    }
