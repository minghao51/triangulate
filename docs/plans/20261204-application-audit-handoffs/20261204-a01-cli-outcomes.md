# A01 — Pipeline exit codes and monitor isolation

**Proposed · P1 · S–M · Wave 1.** [Bundle specification](../20261204-application-audit-remediation-specification.md). Start here unless another card was assigned. This does not change retry stage selection (A05) or analysis quality (A06).

## Evidence and edit surface

A persisted failed case returned normally from `run_case`, was counted by `run_monitor_cycle`, and caused `run-pipeline` to print a successful completion and exit 0. A raised exception can stop later topics from running. Read [pipeline command](../../../src/cli/commands/pipeline.py), [case commands](../../../src/cli/commands/cases.py), [CLI entry points](../../../src/cli/main.py), [service](../../../src/cases/service.py), and [grouped-run fixtures](../../../tests/test_r01_investigation_runs.py). Inventory all callers of the monitor-cycle result before changing its shape.

## Implementation contract

- Classify each configured topic: succeeded, paused for an intentional gate, failed, or interrupted. Prefer the terminal status of **this invocation**, not a previous invocation found by case query or a generic `REVIEW_READY` status. A transport/dispatch exception is a failed topic even when no run row was created. Keep truthful counts and stable input order; attach the case and grouped-run IDs only when known. No new browser or HTTP mutation.
- Catch ordinary per-topic failures at the cycle boundary, not process cancellation or keyboard interrupt. Continue later topics; the recurring monitor should keep scheduling cycles after per-topic failures and log the failing cycle instead of exiting or spinning. Do not turn operator interrupts into ordinary failures or silently retry a case.
- Proposed one-shot contract: 0 for clean execution and intentional pauses (explicitly counted), 1 if any topic failed or was unexpectedly interrupted, 2 for invalid configuration. A valid empty list is an explicitly reported no-op. Missing/unreadable config is configuration failure; document the change for scripts that relied on prior exit 0. Update rerun/fetch-topic exit behavior only where they have the same verified false-green path; keep separately scoped UI/command policy out. Confirm CLI compatibility before implementation.
- Print per-outcome totals, not just “completed N”. Provide a documented opt-in JSON summary suitable for schedulers, or stop for approval if adding an output option is out of scope. Keep diagnostics separate from machine output; no raw provider response or credentials.

## Regression and acceptance

Use Typer's test runner and deterministic provider stubs. Assert: (1) persisted failure → one-shot exit 1, (2) raised first/middle topic → later topics still run, (3) later topic also fails → accurate counts and IDs, (4) manual pause and healthy empty are not failures, (5) bad config and interrupt follow the chosen contract, (6) recurring loop continues to a second synthetic cycle and stops cleanly on an injected interrupt without real sleeps. Verify actual persisted grouped outcomes and prior-run isolation; a text-only assertion is insufficient.

Run focused CLI and grouped-run pytest suites with `uv run`. Document exit codes and summaries in [CLI reference](../../reference/cli.md) and [operations guide](../../reference/cli-operations.md). Deliver tests, exact commands/results, and an operator compatibility note.
