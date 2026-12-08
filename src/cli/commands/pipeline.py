"""Run the configured topic pipeline once."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import NoReturn

import typer
from rich.console import Console

from src.cases._support import MonitorCycleReport
from src.cases.service import _bounded_error_message
from src.cli.commands.cases import (
    RuntimeConfigError,
    TopicsConfigError,
    build_case_service,
    load_topics_config,
    preflight_runtime_config,
)

console = Console(soft_wrap=True)
# Machine summaries own stdout; human diagnostics go to stderr so `--json` stays
# parseable and free of Rich markup.
diagnostic_console = Console(stderr=True, soft_wrap=True)

EXIT_CODE_OK = 0
EXIT_CODE_TOPIC_FAILURE = 1
EXIT_CODE_INVALID_CONFIGURATION = 2


def _outcome_name(report: MonitorCycleReport) -> str:
    counts = report.counts()
    if counts["interrupted"]:
        return "interrupted"
    if counts["failed"]:
        return "failed"
    if not counts["topics"]:
        return "no-op"
    if counts["paused"]:
        return "paused"
    return "succeeded"


def _summary_payload(
    report: MonitorCycleReport,
    exit_code: int,
    error: str | None = None,
    outcome: str | None = None,
) -> dict:
    """Documented machine summary: stable keys, stable topic order, bounded errors."""
    return {
        "command": "run-pipeline",
        "counts": report.counts(),
        "error": error,
        "exitCode": exit_code,
        "outcome": outcome
        or ("invalid-configuration" if error is not None else _outcome_name(report)),
        "requestedTopics": report.requested,
        "topics": [
            {
                "caseId": outcome_item.case_id,
                "error": outcome_item.error,
                "index": outcome_item.index,
                "outcome": outcome_item.outcome,
                "query": outcome_item.query,
                "runId": outcome_item.run_id,
                "runStatus": outcome_item.run_status,
            }
            for outcome_item in report.outcomes
        ],
    }


def _emit(
    report: MonitorCycleReport,
    exit_code: int,
    *,
    json_output: bool,
    error: str | None = None,
    outcome: str | None = None,
) -> None:
    if json_output:
        typer.echo(
            json.dumps(
                _summary_payload(report, exit_code, error, outcome), sort_keys=True
            )
        )
        return
    if error is not None:
        # Verbatim: exception/config text may contain ``[...]`` that Rich would
        # otherwise treat as markup and silently delete.
        console.print(error, style="red", markup=False)
        return
    if not report.outcomes:
        console.print("[yellow]No topics configured in topics.yaml; nothing to run[/yellow]")
        return
    console.print(f"[bold]run-pipeline finished:[/bold] {report.summary_line()}")
    for line in report.diagnostic_lines():
        console.print(line, style="yellow", markup=False)


def _fail_startup(
    message: str, *, exit_code: int, outcome: str, json_output: bool
) -> NoReturn:
    """Report a failure that happened before any topic ran, then exit."""
    bounded = _bounded_error_message(message)
    _emit(
        MonitorCycleReport(),
        exit_code,
        json_output=json_output,
        error=bounded,
        outcome=outcome,
    )
    if json_output:
        diagnostic_console.print(bounded, style="red", markup=False)
    raise typer.Exit(code=exit_code)


def _fail_configuration(message: str, *, json_output: bool) -> NoReturn:
    """Reject unusable configuration before any service or database work."""
    _fail_startup(
        message,
        exit_code=EXIT_CODE_INVALID_CONFIGURATION,
        outcome="invalid-configuration",
        json_output=json_output,
    )


def cmd_run_pipeline(*, json_output: bool = False) -> None:
    """Run the topic case pipeline for configured topics once.

    Exit codes: 0 when every topic succeeded or paused for an intentional gate
    (an empty configuration is an explicit no-op), 1 when any topic failed or was
    interrupted, 2 for unusable configuration.
    """
    topics_path = Path("./topics.yaml")
    try:
        topics = load_topics_config(topics_path)
    except TopicsConfigError as exc:
        _fail_configuration(str(exc), json_output=json_output)

    if not topics:
        _emit(MonitorCycleReport(), EXIT_CODE_OK, json_output=json_output)
        return

    try:
        preflight_runtime_config()
    except RuntimeConfigError as exc:
        _fail_configuration(str(exc), json_output=json_output)

    try:
        service = build_case_service()
    except Exception as exc:  # noqa: BLE001 - storage/runtime, never a config error
        # Configuration was already validated above, so this is a genuine
        # storage/runtime failure: an invocation failure (exit 1), not exit 2.
        _fail_startup(
            f"Could not initialize the case service: {exc}",
            exit_code=EXIT_CODE_TOPIC_FAILURE,
            outcome="failed",
            json_output=json_output,
        )

    report = asyncio.run(
        service.run_monitor_cycle_report(topics, output_root=Path("./output"))
    )
    exit_code = (
        EXIT_CODE_TOPIC_FAILURE if report.has_failures() else EXIT_CODE_OK
    )
    _emit(report, exit_code, json_output=json_output)
    if exit_code != EXIT_CODE_OK:
        raise typer.Exit(code=exit_code)
