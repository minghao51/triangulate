# A05 — Resume, replay, and recompute

**Proposed · P1 · M · Wave 2; after A01.** [Bundle specification](../20261204-application-audit-remediation-specification.md). Freeze the scope contract before A06 changes outcome metadata.

## Evidence and edit surface

On the audited service default, an `INVESTIGATE` failure advanced the next run to `ARBITRATE`; no article work ran. Explicitly starting at `INVESTIGATE` read all stored articles despite the original triage limit. The CLI default explicitly starts at `RETRIEVE`; do not conflate it with the implicit service path. Read [service stages and hydration](../../../src/cases/service.py), [case CLI](../../../src/cli/commands/cases.py), [grouped runs](../../architecture/20261118-investigation-runs.md), [writer fencing](../../architecture/20261118-case-writer-fencing.md), and [run tests](../../../tests/test_r01_investigation_runs.py).

## Implementation contract

| Intent | Stage selection | Input contract |
| --- | --- | --- |
| Resume after failure | First failed or interrupted stage of the relevant preceding attempt, not its successor | Reuse required committed inputs of that invocation; reject if not provable |
| Resume after manual pause | Stage after the gate only once its required condition is satisfied | Same committed input scope; no bypass of the manual decision |
| Replay from a selected stage | Explicit chosen stage | Reuse validated predecessor inputs, including ordered triage article IDs and parameters when entering downstream of triage |
| Recompute | Explicit fresh scope, normally starting no later than the stage that computes those inputs | New parameters and selection recorded, not silently inherited or expanded |

- Inventory callers and legacy payloads first. Propose the smallest CLI affordance; preserve `case rerun --from retrieve` as an explicit recompute path and do not silently reinterpret existing scripts. Document whether terminal successful runs need an explicit choice. Do not claim deterministic LLM output: replay means the same proven inputs, not identical responses.
- Resolve source run/checkpoint by case ownership and invocation lineage. Reuse ordered, deduplicated, bounded scope plus known parameters and relevant context; if an article revision/body cannot be tied to the recorded input, report planned IDs vs exact content honestly or refuse exact replay. Never fall back to all articles. A legitimately recorded empty selection is different from no checkpoint.
- Persist intent, predecessor, source checkpoint/reference, requested/effective stages and scope count using existing run metadata if possible. Each invocation keeps its own ID, attempts, fencing and terminal state. No mutation of previous snapshots, artifacts, or review decisions. No new persistence engine or checkpointer is required; request approval if a migration is necessary.

## Regression and acceptance

Use three synthetic articles with a one-article triage limit. Force a failed investigation, resume with no explicit stage, assert first attempted stage and exact ordered inputs; compare explicit replay and fresh recompute. Cover paused and blocked gates, last-stage failure, missing/stale/cross-case checkpoint, legitimate empty, and interruption under ownership. Assert no overwrites or false success; report intentional rejection and the operator remedy. Test rerun contract, rerun CLI, fencing, snapshot/run lineage, and retained previous report behavior. Include a compatibility note and any exact-input limitations.
