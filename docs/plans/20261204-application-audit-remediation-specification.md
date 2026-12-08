# Application audit remediation — specification and pickup order

**Status:** Proposed, not implemented. **Audited baseline:** `a3354ce` (2026-12-04). Recheck the actual checkout when picking up a card; do not reset to the audit commit. This plan does not supersede the [delivered November remediation](../archive/plans/20261124-audit-remediation-specification.md) or authorize its old release sequence.

**Goal:** make execution, evidence, historical context, and report availability agree across CLI, SQLite, API, and browser. Keep the local-first design: the case runner is sequential with manual gates; LangGraph is a separate article-level party-analysis branch. Neither needs replacing to deliver these fixes.

## Start here

| Wave | Card | Covers | Priority / effort | Dependency |
| --- | --- | --- | --- | --- |
| 1 | [A01 — Pipeline exit codes and monitor isolation](20261204-application-audit-handoffs/20261204-a01-cli-outcomes.md) | False green exit; per-topic failure isolation; machine-readable outcome | P1 / S–M | None |
| 1 | [A02 — Corroboration graph truth and controls](20261204-application-audit-handoffs/20261204-a02-corroboration-graph.md) | Effective relations; inferred mentions; filter/export parity; graph controls and layout | P1 + P2 / M | None |
| 1 | [A03 — Historical selector guard on every case route](20261204-application-audit-handoffs/20261204-a03-historical-routes.md) | Live data shown under a pin; all four dedicated routes | P1 / S–M | None |
| 1 | [A04 — Mobile Pipeline Monitor and reader quality](20261204-application-audit-handoffs/20261204-a04-reader-quality.md) | Stage overlap first; history statuses, time, pagination, linkage and launch guide | P2 / M | Only pagination/projection wiring may coordinate with A07 |
| 2 | [A05 — Resume, replay, and recompute](20261204-application-audit-handoffs/20261204-a05-rerun-scope.md) | Failed-stage selection; bounded, reproducible article scope | P1 / M | A01 command semantics; before A06 shared run-contract changes |
| 2 | [A06 — Analysis quality and report provenance](20261204-application-audit-handoffs/20261204-a06-analysis-quality.md) | Fallback vs valid-empty; publication policy; prior-report label; labeled evaluation set | P1 + P2 / M | A05 scope contract; coordinate artifact metadata with A07 |
| 3 | [A07 — Bounded reads and current-report artifacts](20261204-application-audit-handoffs/20261204-a07-read-projections-artifacts.md) | Polling overfetch; equal artifact policy for current/frozen reports; synthetic measurement | P2 / M per part | Agree A04 pagination and A06 provenance contracts before shared edits |
| 3 | [A08 — Integration and CI gate](20261204-application-audit-handoffs/20261204-a08-integration-ci.md) | Interaction coverage; seeded pipeline-to-browser contract; repository CI | P1 release gate / M | Wire focused checks from Wave 1 early; final gate after accepted cards |
| Separate owner gate | [A09 — Shared deployment readiness](20261204-application-audit-handoffs/20261204-a09-deployment-readiness.md) | Local trust boundary; auth, readiness, backup/restore; D01 separation | Blocker **only if shared deployment is intended** / L | Explicit owner decision; A07 artifact parity and A08 evidence before rollout |

Effort includes regression work for one engineer: **S** up to a day, **M** 2–5 days, **L** one week or more. Estimates are not a schedule. Ship the first useful change on each card; A02/A04/A07 have separable increments. Run one implementation writer at a time unless the owner explicitly coordinates isolated, non-overlapping patches. Files that deserve serial edits: `src/cases/service.py`, `src/http/app.py`, `frontend/src/services/api.ts`, and shared browser fixtures. Do not make Wave 1 wait for a new CI workflow or Wave 2 design decisions.

## Audit evidence and limits

- **Pipeline:** `run-pipeline` printed a completion total and exited 0 with a persisted `FAILED` case. After a forced `INVESTIGATE` failure, the service default rerun started at `ARBITRATE`; explicitly starting `INVESTIGATE` read all three articles despite original triage selecting one. The CLI default was **explicit `RETRIEVE`**, not the service default. An autonomous run with unavailable extraction published a zero-claim report with `succeeded`, `complete_requested_scope`, and an open parse-failure exception.
- **Browser:** with synthetic data, the graph export marked `reported_by` as animated support and was unchanged after toggling Evidence off. Image export is a placeholder. `/pipeline?snapshot=…` kept the selector and showed current stage attempts. At 375px adjacent stage controls overlapped by 20px with no document overflow. A keyboard activation still opened stage details. Run-history presentation and polling overfetch were source findings, not performance measurements.
- **Verification on the baseline, not acceptance of this plan:** backend **937 passed, 9 integration deselected** (separate completed run); frontend `npm run check` and **588 tests** passed; selected mocked Chromium projects **152 passed, 1 skipped**; 11 focused backend checks also passed. Synthetic browser checks are not live-provider, physical-device, Safari or deployment evidence. Do not reuse these counts as results for any new diff. Earlier recorded multi-engine evidence belongs to its own baseline.

## Invariants and decisions

1. **Do not broaden the product boundary.** CLI/service remains the only pipeline trigger. HTTP inspection remains GET-only; keep the three review/exception/annotation POSTs, writer fencing, and historical no-substitution behavior. Shared deployment, scheduled production jobs, browser-triggered runs, new dashboards and new AI stages are not part of this remediation.
2. **Never collapse distinct facts.** An invocation completing is not proof of full retrieval, usable extraction, independent corroboration, or report freshness. Separate missing, unknown, invalid, empty, deferred, failed, and stale where relevant. Keep current/history selectors and grouped run/stage attempt IDs distinct.
3. **Additive changes by default.** Preserve old commands, routes, readers and artifact formats unless a card calls out a proposed compatibility change. New migrations, public API shapes, policy defaults, or hosted identity providers require an explicit decision before editing. Legacy means unknown/unavailable, never inferred success. No backfill or reanalysis of historical records in this bundle.
4. **Keep existing safeguards.** No weakening quote alignment/effective relations, snapshot validation, review decision binding, owner-token checks, acquisition honesty, or the frozen report and read-only artifact protections. Preserve a prior successful publication when a new run fails or pauses.
5. **Keep investigation data out of verification and commits.** Read [CLAUDE.md](../../CLAUDE.md), the [test DB incident](../reference/20261115-test-database-incident.md), and the [refinement contracts](20261123-web-app-refinement-contracts.md). Use `uv run` for Python tooling. Use a reviewed disposable candidate copy with a synthetic config, isolated SQLite/output, no inherited credentials or live-provider egress, and explicit loopback services. Never open, migrate, copy or repair the checkout/live DB as a test fixture. Keep synthetic artifacts outside the tracked tree. A08 specifies the common verification and sign-off protocol.

### Items considered, not silently promoted to implementation

- Older audit fixes and F16/F21 behavior are regression constraints, not tickets to implement again. [Existing backlog](20261121-remaining-work-after-release-c.md) still owns D01 and search concurrency benchmarking. A07 measures operational **stage reads**, not search load.
- Secondary review observations: the baseline bulk helper that logs and skips failures was not found on the active CLI case path; stale negative geocoding-cache behavior and first-entity-only party attribution are follow-up candidates. Do not change extraction logic for these without a representative failing fixture, active-call-path evidence, and a separate scope decision. A06 records any material quality effect discovered during evaluation.
- Route registration order alone was not a bug; the actual route-level guard gap is A03. No generalized layout rewrite is required. A second model extraction on the party branch may be worth measuring later; no optimization or provider-quality claim is implied by this plan.

## Handoff protocol

Pick one card, read its references before editing, and review the intended implementation plan before changing code. Capture a failing regression against the live checkout behavior using **synthetic** data, then make the smallest coherent fix and re-run it. For policy or migration decisions, stop and record the decision needed rather than guessing. Report: card ID and status (`proposed`, `blocked`, `implemented-unverified`, `verified`); baseline/candidate SHA or diff identity; files and public behavior; exact test commands, exit codes, pass/skip evidence; compatibility and rollback; remaining caveats. A focused green run is not release acceptance. No card grants permission to commit, push, deploy, or touch historical data.

### Prompt for the next agent

> Pick up **A01** from `docs/plans/20261204-application-audit-remediation-specification.md` and its linked handoff. Start with a worktree inventory and a proposed implementation plan. Preserve user edits and existing review/ownership boundaries. Reproduce the acceptance scenario using deterministic synthetic fixtures and a disposable runtime; report actual test evidence. Stay inside A01; stop for any policy decision or scope change. No commit, push, deployment, or live database access unless separately authorized.
