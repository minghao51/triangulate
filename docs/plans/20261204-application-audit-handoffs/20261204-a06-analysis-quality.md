# A06 — Analysis quality and report provenance

**Proposed · P1 + P2 · M · Wave 2; after A05.** [Bundle specification](../20261204-application-audit-remediation-specification.md). Coordinate report metadata with A07. Policy below is proposed; obtain explicit owner agreement before changing publication.

## Evidence and edit surface

In autonomous mode a synthetic extraction fallback produced zero claims, an open parse-failure exception, a published report, and grouped run `succeeded` / `complete_requested_scope`. Source coverage can be complete when analysis is not usable. A previously published report can still be current after a newer invocation fails. Read [case service](../../../src/cases/service.py), [baseline extraction](../../../src/ai/baseline_workflow.py), [run model](../../architecture/20261118-investigation-runs.md), [snapshot publication](../../architecture/20261118-case-snapshots.md), and [report reader](../../../frontend/src/pages/tabs/ReportTab.tsx).

## Implementation contract

- Record independent axes for acquisition, execution, and analysis. Keep existing coverage/status semantics for clients; add versioned analysis observations with counts and reason codes. Classify successful non-empty, validated empty, fallback/unusable and unknown/missing outcomes; account for intentionally skipped/unattempted scope without including it in successful extraction. Do not count preserved earlier claims as fresh success. Keep branch/node failures distinguishable from claim absence where diagnostics can prove them.
- Proposal for owner approval: valid-empty is a valid analysis result; mixed usable/unusable work may publish only with a prominent degraded coverage disclosure; a non-empty requested analysis scope with no usable results does not replace the published report or advance the successful baseline, even in autonomous mode. Preserve attempt/capture diagnostics and prior artifacts. Choose and document the terminal status/review transition and operator retry action; do not invent a new enum or hide the run if the existing states cannot express it. Report-only reruns must use proven provenance for reused analysis or mark that analysis unknown, not fresh.
- Show generating grouped run, publication timestamp (not client fetch time), analysis coverage and any known newer failed/paused result in the report UI; frozen view identifies its pinned run only and never substitutes current content. Legacy date/run identity remains unknown when unproven. Keep report artifact, snapshot, and delta publication consistent; preserve fallback write/claim-removal safeguards.
- Add a small deterministic, human-labeled evaluation fixture set: valid-empty versus invalid/fallback extraction, duplicated/syndicated sources vs genuinely distinct records, and contradiction vs attributed reporting. Record expected outcomes, provenance and scoring/limits. This is policy regression coverage, not a live provider quality claim.

## Regression and acceptance

Stub all-fallback, mixed, empty-valid, legacy unknown, and no selected work. Assert persisted analysis counts, run state, exceptions, report/delta publication or withholding, and behavior with and without a prior report. Assert evidence retention and uncertainty labeling. Check current/pinned report UI, newer failed run, read errors, and missing generating identity. Run focused service, snapshot, provenance, API and report UI tests plus one seeded scenario in A08.
