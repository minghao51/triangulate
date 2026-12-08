"""Case-centric CLI commands."""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

import typer
import yaml
from rich.console import Console
from rich.panel import Panel
from rich.prompt import Confirm, Prompt
from rich.table import Table

from src.cases.service import _bounded_error_message
from src.runtime import build_case_service, load_runtime_config
from src.settings import resolve_database_path
from src.storage import CaseStageName, CaseStatus, CaseWriterConflict, get_database
from src.storage.write_guard import claim_case_ownership, new_writer_token, release_case_ownership, validate_case_ownership

logger = logging.getLogger(__name__)
console = Console()


class TopicsConfigError(Exception):
    """A topic configuration that cannot produce a valid topic list."""


class RuntimeConfigError(Exception):
    """Runtime configuration that cannot be used to build the case service."""


def preflight_runtime_config(config_path: Path = Path("config.toml")) -> None:
    """Validate runtime configuration without creating or opening storage.

    ``build_case_service`` reads the same file and then initializes and migrates
    storage, so a malformed TOML document or a non-table section would otherwise
    surface only after a database file exists. This check is deliberately
    read-only: it parses the document and resolves the database path lexically,
    and never creates, opens or migrates a database.
    """
    try:
        config = load_runtime_config(config_path)
    except FileNotFoundError as exc:
        raise RuntimeConfigError(str(exc)) from exc
    except (OSError, ValueError) as exc:  # unreadable file or malformed TOML
        raise RuntimeConfigError(f"Runtime configuration is unusable: {exc}") from exc
    for section in ("ai", "database"):
        value = config.get(section)
        if value is not None and not isinstance(value, dict):
            raise RuntimeConfigError(
                f"Runtime configuration [{section}] must be a table"
            )
    database = config.get("database") or {}
    path = database.get("path")
    if path is not None and not isinstance(path, str):
        raise RuntimeConfigError(
            "Runtime configuration [database].path must be a string"
        )
    try:
        resolve_database_path(path)
    except ValueError as exc:
        raise RuntimeConfigError(
            f"Runtime configuration [database].path is unusable: {exc}"
        ) from exc


def load_topics_config(topics_path: Path) -> list[dict]:
    """Read a topics file into a validated, ordered topic list.

    Missing, unreadable, malformed or non-mapping configuration is rejected here,
    before any service or database work, so a bad file cannot cause a partial run.
    A valid empty list is a real no-op for the caller to report.
    """
    if not topics_path.exists():
        raise TopicsConfigError(f"Config file not found: {topics_path}")
    try:
        with open(topics_path) as handle:
            config = yaml.safe_load(handle)
    except (OSError, yaml.YAMLError) as exc:
        raise TopicsConfigError(f"Could not read config {topics_path}: {exc}") from exc
    if config is None:
        return []
    if not isinstance(config, dict):
        raise TopicsConfigError(
            f"{topics_path} must contain a mapping with a 'topics' list"
        )
    topics = config.get("topics", [])
    if topics is None:
        return []
    if not isinstance(topics, list):
        raise TopicsConfigError(f"{topics_path}: 'topics' must be a list")
    normalized: list[dict] = []
    for index, topic in enumerate(topics, start=1):
        if not isinstance(topic, dict):
            raise TopicsConfigError(f"{topics_path}: topic #{index} must be a mapping")
        query = topic.get("query")
        if not isinstance(query, str) or not query.strip():
            raise TopicsConfigError(
                f"{topics_path}: topic #{index} needs a non-empty 'query'"
            )
        normalized.append(topic)
    return normalized


def cmd_rebuild_case_search(case_id: str) -> None:
    """Rebuild only one case's current search rows under R02 ownership."""
    from src.storage.search import rebuild_case_search_index

    session = get_database().get_session_sync()
    token = new_writer_token()
    try:
        claim_case_ownership(session, case_id, token=token, kind="evidence")
        result = rebuild_case_search_index(session, case_id)
        validate_case_ownership(session, case_id, token, operation="search rebuild")
        release_case_ownership(session, case_id, token)
        session.commit()
        capability = result["capability"]
        if capability.available:
            console.print(f"Search index rebuilt for {case_id}: {result['counts']}")
        else:
            console.print(
                f"Search index unavailable for {case_id}: {capability.reason}; "
                f"indexed counts: {result['counts']}"
            )
    except CaseWriterConflict as exc:
        session.rollback()
        console.print(f"[red]Search rebuild rejected: {exc}[/red]")
        raise typer.Exit(code=1) from exc
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def cmd_list_cases(output: Path = Path("./output")) -> None:
    """List persisted topic cases."""
    service = build_case_service(output)
    cases = service.list_cases()

    if not cases:
        console.print("[yellow]No cases found[/yellow]")
        return

    table = Table(title="Topic Cases")
    table.add_column("ID", style="cyan")
    table.add_column("Query", style="white")
    table.add_column("Status", style="yellow")
    table.add_column("Stage", style="magenta")
    table.add_column("Articles", style="green")
    table.add_column("Events", style="green")
    table.add_column("Updated", style="dim")

    for case in cases:
        table.add_row(
            case.id[:8],
            case.query[:60],
            case.status.value,
            case.current_stage.value if case.current_stage else "-",
            str(case.article_count),
            str(case.event_count),
            case.updated_at.strftime("%Y-%m-%d %H:%M") if case.updated_at else "-",
        )

    console.print(table)


def cmd_show_case(case_id: str, output: Path = Path("./output")) -> None:
    """Show detailed case state."""
    service = build_case_service(output)
    details = service.get_case_details(case_id)
    if details is None:
        console.print(f"[red]Case {case_id} not found[/red]")
        return

    case = details["case"]
    console.print(
        Panel.fit(
            f"[bold]{case['query']}[/bold]\n\n"
            f"Status: [yellow]{case['status']}[/yellow]\n"
            f"Conflict: {case.get('conflict') or 'n/a'}\n"
            f"Stage: {case.get('current_stage') or 'n/a'}\n"
            f"Articles: {case.get('article_count', 0)}\n"
            f"Events: {case.get('event_count', 0)}\n"
            f"Open review items: {case.get('open_review_items', 0)}\n"
            f"Report: {case.get('report_path') or 'n/a'}",
            title=f"Case {case['id']}",
        )
    )

    stage_table = Table(title="Stage Runs")
    stage_table.add_column("Stage", style="magenta")
    stage_table.add_column("Status", style="yellow")
    stage_table.add_column("Attempt", style="cyan")
    stage_table.add_column("Duration", style="green")
    stage_table.add_column("Workflow", style="white")

    for run in details["stage_runs"]:
        stage_table.add_row(
            run["stage"],
            run["status"],
            str(run.get("attempt", 1)),
            f"{run.get('duration_ms') or 0} ms",
            run.get("workflow_name") or "-",
        )
    console.print(stage_table)

    events_table = Table(title="Case Events")
    events_table.add_column("Status", style="yellow")
    events_table.add_column("Title", style="white")
    events_table.add_column("Date", style="cyan")
    for event in details["events"][:15]:
        events_table.add_row(
            event["verification_status"],
            event["title"][:70],
            (event.get("timestamp") or "-")[:16].replace("T", " "),
        )
    console.print(events_table)


def cmd_show_case_workflow(case_id: str, output: Path = Path("./output")) -> None:
    """Show durable workflow checkpoints and agent outputs for a case."""
    service = build_case_service(output)
    workflow = service.get_case_workflow_details(case_id)

    console.print(
        Panel.fit(
            f"Case: [bold]{case_id}[/bold]\n"
            f"Status: [yellow]{workflow.get('status') or 'n/a'}[/yellow]\n"
            f"Stage: {workflow.get('current_stage') or 'n/a'}\n"
            f"Taxonomy: {workflow.get('taxonomy', {}).get('version', 'n/a')}",
            title="Workflow Diagnostics",
        )
    )

    checkpoint_table = Table(title="Checkpoints")
    checkpoint_table.add_column("Stage", style="magenta")
    checkpoint_table.add_column("Key", style="cyan")
    checkpoint_table.add_column("Status", style="yellow")
    checkpoint_table.add_column("Retry", style="green")
    checkpoint_table.add_column("Summary", style="white")
    for checkpoint in workflow.get("checkpoints", [])[:20]:
        checkpoint_table.add_row(
            checkpoint.get("stage_name", "-"),
            checkpoint.get("checkpoint_key", "-"),
            checkpoint.get("status", "-"),
            str(checkpoint.get("retry_count", 0)),
            (checkpoint.get("summary") or "-")[:80],
        )
    console.print(checkpoint_table)

    output_table = Table(title="Agent Outputs")
    output_table.add_column("Stage", style="magenta")
    output_table.add_column("Agent", style="cyan")
    output_table.add_column("Type", style="green")
    output_table.add_column("Summary", style="white")
    for item in workflow.get("agent_outputs", [])[:20]:
        output_table.add_row(
            item.get("stage_name", "-"),
            item.get("agent_name", "-"),
            item.get("output_type", "-"),
            (item.get("summary") or "-")[:80],
        )
    console.print(output_table)


def cmd_review_case(
    case_id: str | None = None,
    *,
    decision: str | None = None,
    notes: str | None = None,
    output: Path = Path("./output"),
) -> None:
    """Review a case, optionally interactively."""
    service = build_case_service(output)
    if case_id is None:
        for case in service.list_cases():
            if case.status == CaseStatus.REVIEW_READY:
                case_id = case.id
                break

    if case_id is None:
        console.print("[yellow]No review-ready cases found[/yellow]")
        return

    details = service.get_case_details(case_id)
    if details is None:
        console.print(f"[red]Case {case_id} not found[/red]")
        return

    case = details["case"]
    console.print(
        Panel.fit(
            f"[bold]{case['query']}[/bold]\n\n"
            f"Status: {case['status']}\n"
            f"Articles: {case.get('article_count', 0)}\n"
            f"Events: {case.get('event_count', 0)}\n"
            f"Open review items: {case.get('open_review_items', 0)}\n"
            f"Notes: {case.get('review_notes') or 'n/a'}",
            title="Case Review",
        )
    )

    contested = [
        event for event in details["events"] if event["verification_status"] == "CONTESTED"
    ]
    if contested:
        table = Table(title="Contested Events")
        table.add_column("Title", style="white")
        table.add_column("Summary", style="dim")
        for event in contested[:10]:
            table.add_row(event["title"][:50], (event.get("summary") or "")[:80])
        console.print(table)

    if decision is None:
        console.print("\n[bold]Actions:[/bold]")
        console.print("  [A]pprove  [R]eject  [X] Action required  [D]efer")
        decision = Prompt.ask(
            "What would you like to do?",
            choices=["a", "r", "x", "d"],
            default="d",
        ).lower()
        decision = {
            "a": "approve",
            "r": "reject",
            "x": "action_required",
            "d": "defer",
        }[decision]

    try:
        reviewed = service.review_case(case["id"], decision, notes)
    except CaseWriterConflict as exc:
        console.print(f"[red]{exc}[/red]")
        return
    console.print(f"[green]Case updated: {reviewed.status.value}[/green]")


def cmd_rerun_case(
    case_id: str,
    *,
    from_stage: str | None = None,
    resume: bool = False,
    replay: bool = False,
    output: Path = Path("./output"),
) -> None:
    """Resume, replay, or recompute an existing case.

    No intent flag keeps the existing recompute behavior of ``--from`` (default
    ``retrieve``). ``--resume`` derives the stage from the preceding invocation;
    ``--replay`` requires an explicit ``--from`` and reuses its recorded inputs.
    """
    if resume and replay:
        console.print("[red]Choose either --resume or --replay, not both[/red]")
        raise typer.Exit(code=1)

    intent = "resume" if resume else "replay" if replay else "recompute"
    stage: CaseStageName | None = None
    if not resume:
        stage_name = from_stage or (None if replay else "retrieve")
        if stage_name is None:
            console.print("[red]A replay needs an explicit --from STAGE[/red]")
            raise typer.Exit(code=1)
        try:
            stage = CaseStageName[stage_name.upper()]
        except KeyError:
            console.print(
                f"[red]Unknown stage: {stage_name}; expected one of "
                "bootstrap, retrieve, triage, investigate, arbitrate, report"
                "[/red]"
            )
            raise typer.Exit(code=1) from None

    service = build_case_service(output)
    try:
        case = asyncio.run(
            service.rerun_case(
                case_id, start_stage=stage, intent=intent, output_dir=output
            )
        )
    except CaseWriterConflict as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1) from exc
    except ValueError as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1) from exc
    console.print(
        f"[green]Case {case.id} rerun complete[/green] "
        f"({case.status.value} / {case.current_stage.value if case.current_stage else 'n/a'})"
    )
    runs = service.get_investigation_runs(case.id, limit=1) or {}
    items = runs.get("items") or []
    if not items:
        return
    detail = service.get_investigation_run(case.id, items[0]["id"]) or {}
    coverage = detail.get("coverageDetails") or {}
    scope = coverage.get("articleScope") or {}
    scope_count = coverage.get("scopeCount")
    console.print(
        f"Intent: {coverage.get('intent') or intent} | "
        f"requested: {coverage.get('declaredStartStage') or '-'} | "
        f"effective: {coverage.get('effectiveStartStage') or '-'} | "
        f"scope: {scope_count if scope_count is not None else 'n/a'}"
    )
    if scope and scope.get("exactContent") is False:
        console.print(
            "[yellow]Exact article content could not be proven. Planned ids: "
            f"{', '.join(scope.get('plannedArticleIds') or []) or 'none'}; "
            f"mismatched: {', '.join(scope.get('mismatchedArticleIds') or []) or 'none'}"
            "[/yellow]"
        )
    if scope.get("stale"):
        console.print(
            "[yellow]The recorded TRIAGE selection predates a later retrieval; "
            "newer articles were not included. Recompute from RETRIEVE to "
            "widen the scope.[/yellow]"
        )


def cmd_case_exception_action(
    case_id: str,
    *,
    exception_id: str,
    action: str,
    notes: str | None = None,
    output: Path = Path("./output"),
) -> None:
    """Update a persisted case exception."""
    service = build_case_service(output)
    try:
        updated = service.update_exception_status(
            case_id,
            exception_id,
            action=action,
            notes=notes,
        )
    except CaseWriterConflict as exc:
        console.print(f"[red]{exc}[/red]")
        return
    console.print(
        f"[green]Exception {exception_id} updated for case {updated.id}[/green]"
    )


def cmd_get_case_owner(
    case_id: str,
    *,
    output: Path = Path("./output"),
) -> None:
    """Print the active case writer (kind/reference/time, never the token)."""
    service = build_case_service(output)
    try:
        owner = service.get_case_owner(case_id)
    except ValueError as exc:
        console.print(f"[red]{exc}[/red]")
        return
    if not owner.get("kind"):
        console.print(f"[green]Case {case_id} has no active writer[/green]")
        return
    table = Table(title=f"Case writer: {case_id}")
    table.add_column("Field", style="cyan")
    table.add_column("Value", style="white")
    table.add_row("kind", str(owner.get("kind")))
    table.add_row("reference", str(owner.get("refId") or "n/a"))
    table.add_row("claimed at", str(owner.get("claimedAt") or "unknown"))
    console.print(table)
    console.print(
        "[dim]The owner token is not displayed. Use the reference with "
        "`case interrupt`.[/dim]"
    )


def cmd_interrupt_case(
    case_id: str,
    *,
    run_id: str | None,
    token: str | None,
    reason: str,
    yes: bool = False,
    output: Path = Path("./output"),
) -> None:
    """Explicitly interrupt the active case writer (CLI-only recovery)."""
    # Every path that does not actually interrupt exits nonzero, so automation
    # cannot mistake a rejected or cancelled recovery for a completed one.
    if not (reason or "").strip():
        console.print("[red]An interrupt reason is required[/red]")
        raise typer.Exit(code=1)
    if not run_id and not token:
        console.print(
            "[red]Provide the active owner reference (--run-id) or --token[/red]"
        )
        raise typer.Exit(code=1)
    if not yes:
        confirmed = Confirm.ask(
            f"Interrupt the active writer on case {case_id}? "
            "The old writer will be unable to commit further case writes.",
            default=False,
        )
        if not confirmed:
            console.print("[yellow]Interrupt aborted[/yellow]")
            raise typer.Exit(code=1)
    service = build_case_service(output)
    try:
        result = service.interrupt_case(
            case_id,
            run_id=run_id,
            token=token,
            reason=reason,
            confirmed=True,
        )
    except (CaseWriterConflict, ValueError) as exc:
        console.print(f"[red]Interrupt rejected: {exc}[/red]")
        raise typer.Exit(code=1) from exc
    interrupted = result.get("interrupted") or {}
    target = result.get("runId") or interrupted.get("refId") or "active writer"
    console.print(
        f"[green]Interrupted {target}[/green] "
        f"(kind: {interrupted.get('kind')}, reason: {result.get('reason')}). "
        "Later case-bound commits from the old writer will fail ownership validation."
    )


def cmd_evaluate_case(
    case_id: str,
    *,
    output: Path = Path("./output"),
) -> None:
    """Run and print a persisted case evaluation."""
    service = build_case_service(output)
    evaluation = service.evaluate_case(case_id)

    console.print(
        Panel.fit(
            f"Case: [bold]{case_id}[/bold]\n"
            f"Evaluation: {evaluation['evaluation_kind']}\n"
            f"Status: [green]{evaluation['status']}[/green]\n"
            f"Overall score: [cyan]{evaluation['summary'].get('overall_score', 'n/a')}[/cyan]",
            title="Case Evaluation",
        )
    )

    metrics_table = Table(title="Evaluation Metrics")
    metrics_table.add_column("Metric", style="cyan")
    metrics_table.add_column("Value", style="green")
    for key, value in evaluation.get("metrics", {}).items():
        metrics_table.add_row(key, str(value))
    console.print(metrics_table)


def cmd_fetch_topic_case(
    query: str,
    output: Path = Path("./output"),
    format: str = "json,markdown",
    max_articles: int = 50,
    relevance_threshold: float = 0.3,
    conflict: str | None = None,
    confirmed_parties: list[str] | None = None,
    manual_links: list[str] | None = None,
    automation_mode: str = "exceptions_only",
) -> None:
    """Run the canonical topic case pipeline."""
    del format  # Reports are always emitted as part of the case bundle.
    service = build_case_service(output)
    try:
        case = asyncio.run(
            service.run_case(
                query=query,
                output_dir=output,
                conflict=conflict,
                confirmed_parties=confirmed_parties,
                manual_links=manual_links,
                max_articles=max_articles,
                relevance_threshold=relevance_threshold,
                automation_mode=automation_mode,
            )
        )
    except CaseWriterConflict as exc:
        console.print(f"[red]{exc}[/red]")
        return
    console.print(f"[green]Case ready:[/green] {case.id}")
    console.print(f"[green]Status:[/green] {case.status.value}")
    console.print(f"[green]Report:[/green] {case.report_path or 'n/a'}")


def cmd_monitor_cases(
    topics_config: Path,
    interval: int,
    output: Path = Path("./output"),
) -> None:
    """Run the recurring topic monitor loop."""
    import time

    try:
        topics = load_topics_config(topics_config)
    except TopicsConfigError as exc:
        console.print(str(exc), style="red", markup=False)
        raise typer.Exit(code=2) from exc

    if not topics:
        console.print("[yellow]No topics configured[/yellow]")
        return

    try:
        preflight_runtime_config()
    except RuntimeConfigError as exc:
        console.print(str(exc), style="red", markup=False)
        raise typer.Exit(code=2) from exc

    service = build_case_service(output)
    console.print(
        f"[bold blue]Monitoring {len(topics)} topic(s) every {interval} minute(s)[/bold blue]"
    )
    try:
        while True:
            try:
                report = asyncio.run(
                    service.run_monitor_cycle_report(topics, output_root=output)
                )
            except Exception as exc:  # noqa: BLE001 - keep scheduling later cycles
                # A cycle-level failure is logged and the loop keeps its schedule;
                # it is never reported as a completed cycle.
                logger.warning("Monitor cycle failed: %s", _bounded_error_message(exc))
                console.print(
                    f"Monitor cycle failed: {_bounded_error_message(exc)}",
                    style="red",
                    markup=False,
                )
            else:
                console.print(
                    f"[green]Completed monitor cycle:[/green] {report.summary_line()}"
                )
                for line in report.diagnostic_lines():
                    console.print(line, style="yellow", markup=False)
            time.sleep(max(interval, 1) * 60)
    except KeyboardInterrupt:
        console.print("\n[yellow]Monitor stopped[/yellow]")

