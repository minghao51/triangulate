# A07 — Bounded reads and current-report artifacts

**Proposed · P2 · M per part · Wave 3.** [Bundle specification](../20261204-application-audit-remediation-specification.md). Part A and B can ship separately. Freeze A04 pagination and A06 provenance field shapes before shared API edits.

## Evidence and edit surface

The two Pipeline Monitor reads poll every five seconds and use full case-detail construction; mapping can load Markdown on a run-history request. Current report preview/downloads rely on stored paths, separate from the bounded frozen-artifact reader. Read [HTTP routes](../../../src/http/app.py), [mappers](../../../src/http/mappers.py), [case projection](../../../src/cases/service.py), [artifact reader](../../../src/cases/artifact_reader.py), [API client](../../../frontend/src/services/api.ts), and [artifact tests](../../../tests/test_refinement_artifact_reader.py).

## Part A — stage status projection

- Choose a narrow GET returning case pointer, bounded recent or grouped stage attempts, and observation/refresh info; alternatively narrow the existing internals if consumers can migrate additively without truncation. Do not silently cap current response shapes. If adding a reader, agree DTO and compatibility with the owner first.
- Query only required stage/case fields, with deterministic ordering and explicit paging/bounds. Avoid full case serialization, Markdown IO, model startup, and writer side effects on this hot path. If data comes from one response, read pointer and attempts consistently; otherwise label observation time per response. Keep last attempt per stage meaningful even when the page does not include it.
- Retain visibility-aware polling, manual retry, and separate unavailable/empty/stale states. Summaries must not describe a paged subset as a total. Preserve reusable React Query keys with explicit scopes and cursor/offset dimensions.
- Test projection work and behavior at small and larger synthetic volumes. Assert unrelated projections and report IO are not called; record environment, case sizes, result/payload bounds, query count and latency distribution (baseline and candidate; same workload, warm/cold clearly separated). Set the budget after a baseline, not an invented threshold. No search-load claim or production load.

## Part B — current report rendering and download

- Route current preview and downloads through the published run's owned artifact and approved startup output root where identity exists. Reuse the frozen reader's containment, symlink/regular-file, bounds and sanitized response policies; validate artifact kind. Do not serve alternate data under a pinned or missing selection.
- Explicitly resolve compatibility for legacy path-only/current manifest fallback: preserve a safe bounded contract when provenance is demonstrable; otherwise report unavailable and explain the supported operator path. Do not infer paths from requests or silently serve a different artifact. Decide and document current manifest fallback and status/media types before changing compatibility.
- GETs stay read-only; current/frozen share storage rules without changing frozen API behavior. Test configured non-default root, healthy current and pinned content, legacy availability decisions, missing/unreadable/oversize cases and no state/filesystem writes. Base defensive checks on existing artifact-reader tests. Use error copy that does not expose filesystem paths.

## Acceptance

Report focused API/reader/frontend tests, synthetic performance evidence for Part A, and compatibility matrix/status evidence for Part B. Update [HTTP API reference](../../reference/http-api.md) when a public contract changes. Include current vs frozen downloads and one bounded monitor request in A08.
