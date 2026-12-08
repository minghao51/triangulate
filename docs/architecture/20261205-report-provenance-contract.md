# Report provenance read-model contract (A06) — frozen for A07

Date: 2026-12-05. Status: **frozen contract for A07**. Source cards:
[A06 — analysis quality and report provenance](../plans/20261204-application-audit-handoffs/20261204-a06-analysis-quality.md),
[A07 — bounded reads and current-report artifacts](../plans/20261204-application-audit-handoffs/20261204-a07-read-projections-artifacts.md).
Depends on the [A05 rerun scope contract](20261204-rerun-scope-contract.md).

This contract fixes the **shape** of the provenance fields that A06 added to the
existing GET read models. It is additive: no migration, no new table, no new
route, no new status or coverage enum. A07 must reuse these shapes for the
current report's preview/download path instead of inventing a parallel manifest.

## `ReportDTO` (`GET /api/cases/{case_id}/report`)

| Field | Type | Meaning |
| --- | --- | --- |
| `status` | `generated` \| `pending` | Unchanged. |
| `markdownPath`, `markdownContent`, `manifestPath` | string \| null | Unchanged. |
| `generatingRunId` | string \| null | The grouped run that published the artifact the case currently points at. `null` = unknown (legacy path-only record), never a nearby or latest run. |
| `publishedAt` | ISO string \| null | Recorded `case_artifacts.created_at` of that publishing artifact row. It is **not** the client's fetch time and not a claim about the bytes on disk. `null` when not proven. |
| `analysis` | `AnalysisObservationDTO` \| null | That run's versioned analysis observation. `null` = the record carries none; no observation is inferred. |

### Derivation (single implementation)

`TopicCaseService._report_provenance` derives the three fields from stored rows
only: `CaseArtifact` whose `path` equals `case.report_path` → its
`CaseStageRun` → its `InvestigationRun`. A run of a different case, a missing
row, or a run that did not end `SUCCEEDED` yields all-`null` — never a
substitute. `analysis` is read from that run's `coverage_details.analysis`.

## `AnalysisObservationDTO`

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | string | `analysis-observation-v1`; unknown versions must not be reinterpreted. |
| `policyVersion` | string | `require-usable-analysis-v1` — the publication policy that produced the verdict. |
| `observed` | bool | Whether this invocation recorded an analysis attempt. |
| `coverage` | `complete` \| `partial` \| `none` \| `unknown` | Analysis axis only. Independent of `InvestigationRun.coverage` (acquisition) and `status` (execution). |
| `counts` | object | `requested, attempted, valid, validatedEmpty, fallback, unavailable, unknown, skipped, unattempted, eventsWithClaims, usable, freshClaimCount`. `requested` is `null` when the scope is unproven; `skipped`/`unattempted` are never successes. |
| `reasonCodes` | string[] | Bounded, sorted, deduplicated factual codes (`structured_output`, `explicit_empty_list`, `no_claims_extracted`, `degraded_analysis`, `no_usable_analysis`, `analysis_unobserved`, `no_articles_selected`, `reused_analysis`, `unproven_analysis`, …). |
| `articles` | object[] | Per-article `articleId, eventId, status, reason, claimCount, fresh` (tri-state). |
| `preservedClaimCount` | int | Stored claims this invocation did not freshly produce. Informational; never upgrades the verdict. |
| `fresh` | bool \| null | `true` only when this run re-extracted; `false` when it reused proven analysis or none could be proven; `null` when the extraction outcome itself is unclassifiable. |
| `reusedFromRunId` | string \| null | Source run when reuse is proven. |
| `exactContent` | bool \| null | A05 `articleScope.exactContent` for the analysed scope. |
| `notice` | string \| null | One bounded disclosure sentence; non-null for `partial`/`none`/reuse. |
| `withheld` | bool \| null | `true` only on a run whose publication was withheld. |

Coverage rules: `complete` = every requested article produced a usable result
(valid claims or a validated empty list) and nothing is unattempted; `partial` =
some usable, some not; `none` = non-empty requested scope with no usable result;
`unknown` = the attempt cannot be classified. A recorded zero-article selection
is `complete` with `no_articles_selected`.

## Publication policy (approved, no new enums)

- A run whose analysis `coverage` is `none` for a non-empty requested scope is
  finalized `FAILED` / `FAILED` with `error_json.reasonCode =
  no_usable_analysis`, publishes **no** report directory, snapshot, delta or
  pointer, and leaves the previous publication in place (also in `autonomous`).
- Mixed results publish normally with `analysis.coverage = partial` and the
  disclosure in run `coverage_details.analysis`, the report JSON/Markdown
  metadata and the report Markdown body.
- The withheld run stays visible in the run history. Retained `parse_failure`
  exceptions are raised to `severity = high` with
  `details.reason_code = no_usable_analysis`.
- Operator retry: `case rerun <id> --replay --from INVESTIGATE`.
- A report-only rerun (no `INVESTIGATE` attempt) reuses the latest recorded
  versioned observation with `fresh = false` and `reusedFromRunId`; without that
  proof the state is `unknown`. It is never reported as fresh.

## `ArtifactDescriptorDTO` (`GET …/investigation-runs/{run_id}/artifacts`)

| Field | Type | Meaning |
| --- | --- | --- |
| `publishedAt` | ISO string \| null | Recorded publication time of this artifact row. Never a fetch time, never a file-bytes claim. |

Unchanged: `artifactId`, `type`, `displayName`, `downloadUrl`,
`recordedChecksum`, `checksumKind`. No filesystem path is exposed. The frozen
pin view reads this descriptor set only; it never reads the current report.

## What A07 may rely on

- `generatingRunId` + `publishedAt` + `analysis` are the current report's
  provenance; a null triple means unknown, and the current download path must
  report unavailable rather than substitute bytes.
- The analysis observation is a recorded fact about the publishing run; it is
  not a re-analysis and must not be recomputed at read time.
- Counts are bounded scalars; nothing in the observation needs Markdown or model
  IO to render.

## What A07 must not do

- Must not derive a generating run from `TopicCase.latest_run_*` fields, the
  newest grouped run, or a neighbouring artifact.
- Must not present the client read time as publication time.
- Must not relax the frozen reader's containment, allowlist, bounds or uniform
  error policy when serving the current report.

## Compatibility and rollback

Every field is additive with a null default; pre-A06 payloads validate and
render as unknown. Reverting the mapper/route fields leaves the stored
`coverage_details.analysis` harmless (unknown consumers ignore it) and the
withheld-publication decision is confined to one policy constant recorded in the
run's `coverage_details.analysis.policyVersion`.

## A07 resolution — bounded reads and current-report artifacts

Owner-approved package (2026-12-05). A07 **reuses** the shapes above and adds no
report field. It resolves current preview/download through the proven generating
run's owned artifact under the frozen reader.

### Current report reads

| Read | Proven `generatingRunId` | Legacy path-only (null triple) |
| --- | --- | --- |
| `GET /api/cases/{id}/report` | `markdownContent` = checked `report_markdown` bytes decoded as UTF-8, or `null` if missing/oversized/non-UTF-8 | `markdownContent` = `null`; `status` stays `generated` |
| `GET /api/cases/{id}/report/markdown` | bytes of that run's `report_markdown` artifact | `404 {"detail":"Report artifact not available"}` |
| `GET /api/cases/{id}/report/manifest` | bytes of that run's `execution_manifest` artifact | `404 {"detail":"Report artifact not available"}` |

- The generating run is resolved only from the stored lineage (`CaseArtifact.path`
  == `case.report_path` → `CaseStageRun` → `SUCCEEDED` `InvestigationRun` of the
  same case). The requested artifact must be owned by that same run and carry
  the requested stored kind.
- The preview/download inherits `read_run_artifact`: approved output root,
  fixed per-type filename, lexical containment, `O_NOFOLLOW` component walk,
  regular-file/`fstat` check, 50 MiB cap and one uniform sanitized miss. No
  filesystem path appears in any error body.
- Media types are unchanged: `text/markdown` for the report, `application/json`
  for the manifest; `X-Content-Type-Options: nosniff` and attachment disposition
  are the frozen reader's values.
- The full case-detail payload (`GET /api/cases/{id}` and the tab slices) no
  longer embeds Markdown: `tabs.report.markdownContent` is `null` there. The
  dedicated `GET /api/cases/{id}/report` is the only preview reader, so a
  run-history read cannot perform report IO.
- The inline `report_bundle` fallback and direct `latest_manifest_path` serving
  are removed from the current-report path. `latest_manifest_path` stays in the
  DTO for compatibility but is never served as bytes.
- Legacy path-only records are **unavailable**, never substituted. The supported
  operator path is
  `uv run triangulate case rerun <case-id> --replay --from report`, which
  publishes a new proven artifact and pointer.
- GETs remain read-only; the current and frozen paths share storage rules
  without changing frozen API behavior. A pinned run never reads the current
  report.

### Pipeline-status projection (Part A)

`GET /api/cases/{case_id}/pipeline-status?limit=25&offset=0` returns one
read-only observation (`observedAt`) of the case pointer, one deterministic page
of recorded stage attempts, whole-case status/duration aggregates and one
last-attempt summary per stage. It does not serialize a case detail, read
Markdown, start a model/taxonomy or write. It is additive; existing unbounded
response shapes are unchanged.
