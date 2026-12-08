# Rerun scope contract (A05) — frozen for A06

Date: 2026-12-04. Status: **frozen contract for A06**. Source card:
[A05 — Resume, replay, and recompute](../plans/20261204-application-audit-handoffs/20261204-a05-rerun-scope.md).
Implementation: `TopicCaseService.run_case` / `rerun_case` in
`src/cases/service.py`; CLI `case rerun` in `src/cli/main.py` and
`src/cli/commands/cases.py`.

This contract describes what a new invocation may reuse from a preceding one.
It is additive: no new table, migration, checkpointer or public HTTP surface was
added. Requested/effective stages, intent, source run/checkpoint and the article
scope are recorded inside the existing grouped-run `parameter_snapshot` and
`coverage_details` JSON.

## Intents

| Intent | CLI | Stage selection | Reused inputs |
| --- | --- | --- | --- |
| Resume | `case rerun <id> --resume` (service default when no stage is given) | First `FAILED`, `RUNNING` (interrupted) or never-attempted stage of the latest invocation; for a `PAUSED` invocation, the stage after the recorded gate | Parameters and committed checkpoints of that invocation |
| Replay | `case rerun <id> --replay --from STAGE` | The explicit stage | Validated predecessor inputs; ordered TRIAGE article IDs and parameters when the stage is downstream of TRIAGE |
| Recompute | `case rerun <id> [--from STAGE]` (default `retrieve`) | Explicit stage, clamped back to the stage that computes its inputs | New parameters; new selection recorded after TRIAGE |

Resume refuses when the latest invocation `SUCCEEDED`: a terminal success has no
failed/interrupted stage to continue. The operator must choose `--replay` or an
explicit `--from` recompute. This is deliberate and documented; it is not a
silent "rerun the last stage".

Recompute from a stage that consumes an in-memory selection (`INVESTIGATE`)
starts at `TRIAGE` instead. The requested and effective stages are both recorded
and printed, so an existing `case rerun --from investigate` script gets a visible,
honest effective-stage change instead of reading every stored article. Recompute
from `RETRIEVE` keeps its old meaning. `ARBITRATE`/`REPORT` consume durable DB
state, so they remain valid explicit recompute/replay stages.

## Checkpoint and lineage resolution

- The source invocation is the latest grouped run for the case, unless an
  explicit `source_run_id` (replay only) is supplied. A source run owned by a
  different case is rejected.
- A `RUNNING` latest invocation is rejected until it finishes or is interrupted.
- The first non-completed stage is derived from the run's own `case_stage_runs`:
  first `FAILED`, then `RUNNING` (an interrupted in-flight stage), then a
  requested stage with no `COMPLETED` attempt. Every requested stage completed
  but the run still failed → the last requested stage is retried.
- A paused gate comes from `coverage_details.pausedAfterStage` (falling back to
  `metadata.manual_gate.stage`). Resume is refused while the gate condition is
  open. `blocked` mode records a policy gate (`reason=blocked_mode`) where the
  explicit resume is the decision; `safe` mode records `reason=open_exceptions`
  and refuses until the listed exceptions are resolved.
- An INTERRUPTED run resumes at the stage whose attempt is `RUNNING`; the
  interrupt writer keeps the terminal run state and the resume creates a new ID.

## Article scope proof (TRIAGE checkpoint)

The scope is the ordered, deduplicated `selected_article_ids` plus per-article
body digests recorded by the TRIAGE attempt (artifact `triage_result` /
`metrics_json`). Resolution walks the predecessor chain from the source run and
falls back to the latest committed TRIAGE checkpoint only when there is no source
run. A triage attempt that recorded no selection at all is **missing**; a
recorded empty list is a legitimate zero-article scope.

`coverage_details.articleScope` / `parameter_snapshot.articleScope` record:

| Key | Meaning |
| --- | --- |
| `selectedArticleIds` / `plannedArticleIds` | Ordered recorded IDs |
| `selectedCount` | Scope size (also `scopeCount` on the run) |
| `exactContent` | Every selected body resolves and matches its recorded digest |
| `mismatchedArticleIds` | Body digest differs from the checkpoint |
| `unknownContentArticleIds` | No body/digest could be proven |
| `missingArticleIds` | Recorded ID no longer resolves for this case |
| `stale` | A later `COMPLETED` RETRIEVE exists than the TRIAGE checkpoint |
| `sourceRunId` / `sourceStageRunId` | Provenance of the scope |

Behaviour:

- **Never** fall back to all articles. A direct `INVESTIGATE` call resolves the
  latest committed TRIAGE checkpoint or refuses.
- Resume with missing/stale/unproven exact content is refused with a remedy
  (`--replay --from INVESTIGATE` or recompute from `TRIAGE`).
- Replay with missing IDs is refused. Replay with changed/unproven bodies
  proceeds over the planned IDs and records `exactContent=false` plus the
  mismatched IDs — it does not claim byte-identical inputs.
- No deterministic LLM claim: replay means the same proven inputs, not identical
  model output.

## Invocation isolation

Every invocation keeps its own `InvestigationRun.id`, sequence, attempts,
writer fencing, terminal status/coverage and snapshot. A rerun never mutates a
prior run row, stage run, artifact or review decision, and a failed/paused rerun
never publishes a snapshot or overwrites the previous report pointer. Report
files are written to the new run's `runs/<run_id>` directory; an existing
directory is never overwritten.

## What A06 may rely on

- `coverage_details.intent`, `declaredStartStage`, `effectiveStartStage`,
  `sourceRunId`, `sourceCheckpoint`, `articleScope`, `scopeCount`.
- `parameter_snapshot` carries the same keys plus the effective run inputs.
- `articleScope.selectedCount == 0` with `exactContent=true` is a valid empty
  selection, distinct from a missing checkpoint (which has no scope object).
- A06 must not reinterpret a resume/replay as a fresh retrieval, and must not
  enlarge the recorded scope when publishing report provenance.
