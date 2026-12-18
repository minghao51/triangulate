# Test suite audit (2026-12-08)

Two-pass reduction of the Python and frontend test suites: audit first, apply
approved verdicts second. No production code was changed.

## Baseline (before any change)

| Suite | Result | Coverage |
| --- | --- | --- |
| `uv run pytest -q` | 1033 passed, 9 deselected, 26m37s | 86% (9260/10825 statements) |
| `cd frontend && npx vitest run` | 674 tests, 2 failing at the 5 s default | 87.23% lines, 79.83% branches, 83.16% functions |

Lowest-covered Python areas at baseline: `src/ai` 70%, `src/cli` 69%,
`src/ingester` 81%.

The two frontend failures were `ClaimsTab.test.tsx:117` and
`EvidenceTab.test.tsx:115` — both built 500 rows to assert "at most 50 rows
per page" and took 5.3 s / 6.1 s against the 5 s default timeout. Both pass
at a 30 s timeout, so the failure was test-cost, not product behaviour.

`triangulate.db` SHA-256 was captured before and after the full backend run
and was unchanged, confirming the conftest isolation guard held.

## Method

Six read-only worker audits partitioned the suite by area. Every cluster got:

- the behaviour it protects,
- a realistic bug it would catch (a test with no nameable bug is a DELETE
  signal),
- a verdict: KEEP, MERGE, REWRITE or DELETE.

A reader-style reviewer then adversarially verified the highest-risk
DELETE/MERGE claims against the files and the A01–A08 handoff contracts in
`docs/plans/20261204-application-audit-handoffs/`.

## Verdict tallies

| Area | Audited | KEEP | MERGE | REWRITE | DELETE |
| --- | --- | --- | --- | --- | --- |
| Python orchestration/CLI | 128 | 99 | 7 | 11 | 11 |
| Python storage/schema | 202 | 140 | 39 | 16 | 7 |
| Python AI/HTTP/readers | 416 | 312 | 50 | 20 | 34 |
| Frontend pages/tabs | 405 | 242 | 109 | 31 | 23 |
| Frontend components/services | 236 | 138 | 67 | 16 | 15 |
| Playwright gate | 60 blocks (124 cells) | 67 | 6 | 11 | 40 |
| **Total** | **1447** | **998** | **278** | **105** | **130** |

## Reviewer blocks (verdicts not applied as proposed)

- `Button.test.tsx` — keep the variant/size, `type="button"`, prop
  passthrough, `aria-busy` and disabled-click tests; delete only the native
  focusability test.
- `test_topic_analyzer.py` — the tests are weak but not all tautological;
  keep `prioritize_sources_empty` and rewrite the rest with a stubbed LLM.
- `OperatorLaunchGuide.test.tsx` — keep the clipboard-denied fallback test;
  the browser gate accepts either outcome and never exercises denial.
- `test_case_service.py::test_blocked_automation_stops_after_each_stage` —
  do not delete until its side effects are diffed against the R01/A05
  service-level gate tests.
- `core-states.spec.ts` — no bulk delete; each cell needs a verified Vitest
  equivalent and must not assert a browser-only property.
- `test_database.py` — keep the enum/persistence assertions; drop only the
  bare ORM round-trips.
- `tests/e2e/app.spec.ts` — the "stale mocks" claim was not proven; check
  the live mapper paths before deleting the case-detail test.
- `test_a07_read_projections.py::test_missing_timestamp_rule_is_undeterminable`
  — kept as a defensive legacy-null branch test.

## Behaviours with no test (pass-1 gaps)

Python:

- `run_monitor_cycle_report` still-running branch.
- `_outcome_name` precedence with paused and failed topics in one cycle.
- `fetch-topic` exit behaviour.
- `load_topics_config` numeric/enum validation.
- `build_source_summary` transitivity.
- `open_read_only_session` refusing a write.
- Write-guard stale-token release and token-supplied-but-unowned branch.
- Duplicate `canonical_name` or missing `aliases` in one party batch.
- `history.build_snapshot_delta` exception/review/narrative change types.
- `resolve_publisher_identity` conflicting explicit `publisher_key` values.

Frontend:

- List-read error and empty branches (CaseExplorer, Dashboard).
- Arrow-key tab navigation (only `aria-selected` is asserted).
- Clipboard-denied launch guide in a real browser.
- `downloadBlob` filename from `Content-Disposition`.
- A03 escape→intended-read on Network/Sources/Narratives
  (`RouteCase.readPath` was declared and never read).
- A04 keyboard entry into the run-history scroll region.

## Applied rule

`CLAUDE.md` §4 now carries the rule:

> Add a test only if you can name the bug it catches. Prefer extending a
> parametrized test over adding a new one. Never edit an assertion just to
> make it pass.

## Pass 2 result

94 test files changed, 4410 insertions / 5834 deletions. No production file was
modified.

| Suite | Before | After |
| --- | --- | --- |
| Backend test functions | 747 | 631 |
| Backend `uv run pytest -q` | 1033 passed, 9 deselected, 26m37s | 957 passed, 7 deselected, 21m03s |
| Backend coverage | 86% (9260/10825) | 85% (9250/10825) |
| Frontend vitest blocks | 643 (674 cases) | 470 (541 cases) |
| Frontend vitest result | 2 failed at 5 s default | 541 passed, 0 failed, 10–14 s |
| Frontend coverage | 87.23% lines / 79.83% branches | 87.03% lines / 79.72% branches |
| Playwright declared blocks | 60 | 49 |

Backend deselected fell from 9 to 7 because two unconditionally-skipping
integration tests in `test_qwen_integration.py` were deleted.

### Verification run

- `uv run pytest -q` — 957 passed, 0 failed, 7 deselected (21m03s).
- `uv run ruff check src tests` — all checks passed.
- `cd frontend && npm run check` — lint, typecheck and build passed.
- `cd frontend && npx --no-install vitest run` — 37 files, 541 tests passed.
- Playwright refinement gate (Chromium 1280x800): all gate specs passed (including
  the split `a02` cases, per-route `a03` escape/read, `a04`, `a06`, `a07`,
  `a11y-keyboard`, `core-screens`, `core-states`, `optional-history`).
  `chromium-375x812` passed for `a02` and `a04` (the 320px case is confined to
  the 1280 projects).
- `triangulate.db` SHA-256 unchanged after every run.

### Behaviour no longer tested (residual risk)

- Qwen: retry/fail-fast, concurrency, timeout and live-credential coverage
  (the deleted tests were generic-`Exception` mocks or unconditional skips;
  real retry is covered in `test_audit_external_boundaries.py`).
- `TopicAnalyzer.extract_date_range` fallback (the two tests only asserted the
  return type).
- `Badge.tsx` rendering/variants/dot (no gate asserts badge colour).
- Graph edge colour-distinctness and exhaustive export key membership.
- `SourceAnalysis` document-wide independence sentence scanner; Monitoring and
  Pipeline Monitor negative capability-copy sweeps.
- `core-states`: 26 cells are now Vitest-only (no browser overflow/console/
  GET-audit for those state renders).
- `core-screens` heading-only cells for `/cases/new`, `search`, `network`,
  `/ai-info`.
- `b03` pipeline log-line, case-detail retry and source/narrative error-retry
  checks (unit-only now).
- `test_s01_search_index.py` no longer asserts the migration-14 denial details;
  it checks missing-index capability and recovery.

### Observation for follow-up (not changed)

At 640×400 CSS px (200% zoom approximation) the `Parties` link in
`nav.case-tabs-nav` reports `right ≈ 702` while the document `scrollWidth` stays
within the viewport (it is clipped rather than scrolling). The gate asserts the
document-level contract; the clipped link is a pre-existing layout observation,
not a regression from this change.

## Follow-up round

### Full Playwright matrix

- Chromium (all four projects, 375/768/1280/journeys): **234 passed, 4 skipped**.
  Re-run after the later CSS and write-outcome changes: same result.
- Firefox journeys and both WebKit projects **could not launch** on this host:
  `playwright` expected `firefox-1572` and `webkit-2388`, only older builds are
  installed. Recorded as **not proven**, not as a pass.
  To close: `npx playwright install firefox webkit` (WebKit also needs the
  host's `libavif16`).

### Two observations resolved

1. **640px nav.** Root cause: the `@media (max-width: 768px)` block in
   `CaseIntelligenceCenter.css` forced `.case-nav-groups` to
   `flex-wrap: nowrap; overflow-x: auto` (and `.case-nav-list` to `nowrap`), so
   the strip became a horizontal scroller whose links extended past the
   viewport. The media query now lets the nav wrap; the geometry assertion is
   back in `a11y-keyboard.spec.ts` (every visible `nav.case-tabs-nav a` inside the
   viewport at 640×400).
2. **Signature-backfill index sync.** `TopicCaseService._recompute_case_claim_aggregates`
   backfilled `claim.claim_signature` without resyncing `case_search_index`
   (unlike the `_support.py` copy). Fixed in `src/cases/service.py` to call
   `sync_event_index` for backfilled events in the same transaction;
   `test_signature_backfill_resynchronizes_claim_metadata` now drives the public
   `ingest_osint_artifact` path.

### Defects found by the new tests and fixed

- `frontend/src/services/api.ts`: trailing slash in `VITE_API_BASE_URL` produced
  `//api/...`; a 204/empty success body threw on `response.json()`.
- `src/storage/party_service.py`: two entries with the same `canonical_name` in
  one batch collided on commit (in-batch dedupe added); an entry without
  `aliases` raised `KeyError`.
- `build_snapshot_delta` intentionally has no narrative change type (the frozen
  vocabulary in `20261118-case-snapshots.md` lists seven types); the new test
  now asserts that contract instead of inventing a type.

### New tests (16)

- CLI/service: `fetch-topic` exit behaviour; paused+failed precedence; a
  still-running grouped run classifying as interrupted.
- Storage/provenance: write-guard token-on-unowned and stale-token release;
  read-only session refuses writes; party duplicate canonical name and missing
  aliases; dependency-group transitivity; exception/review change origin;
  narrative is not an invented change type.
- Frontend: `downloadBlob` filename derivation, empty-204 success, trailing-slash
  base URL.

### Structural

- `docs/README.md` links this audit.
- `.github/workflows/ci.yml`: backend (ruff + pytest), frontend (`npm run check`
  + `npm run test:ci`), and a bounded Chromium gate (1280 project). Locked
  dependencies, `permissions: contents: read`, no provider credentials, report
  uploaded on failure. Action tags are version pins, not SHA pins.
- Write-outcome state machine extracted to `frontend/src/pages/write-outcome.ts`
  (97 lines); `CaseIntelligenceCenter.tsx` −72 lines, `ExceptionsTab.tsx` −58
  lines, dead `blocksRowPost` removed. Tests unchanged and passing.
- Raw f-string SQL in test seeding: none remain (`test_database.py` now uses a
  Core `select`); the analyzer hits on literal-only `text("...")` calls are
  false positives.

### Final numbers

| Suite | Pass-1 baseline | After pass 2 | After follow-ups |
| --- | --- | --- | --- |
| Backend test functions | 747 | 631 | 643 |
| `uv run pytest -q` | 1033 passed | 957 passed | **969 passed, 7 deselected** |
| Backend coverage | 86% | 85% | 85% (10836 statements) |
| Frontend vitest tests | 674 (2 failing) | 541 | **545 passed** |
| Frontend lines / branches | 87.23% / 79.83% | 87.03% / 79.72% | 87.0% / 79.7% |
| Playwright (Chromium) | n/a | n/a | 234 passed, 4 skipped |

`uv run ruff check src tests` clean; `npm run check` clean; `triangulate.db`
SHA-256 unchanged.

## Round 3 — crossing the browser engines, CI and the rest

### Full Playwright matrix across engines

- Chromium (375/768/1280 + journeys): 234 passed, 4 skipped.
- WebKit (1280 + 375) and Firefox journeys: **157 passed, 3 skipped** after
  `npx playwright install firefox webkit` (the earlier absence was a host
  tooling gap, not a product regression).
- Whole matrix: 391 passed, 7 skipped, 0 failed.

### CI

- First run failed only in the gate job: ubuntu26.04 runners are not supported
  by `playwright install --with-deps chromium`. The refinement config already
  uses `channel: 'chrome'`, so the install step was removed and replaced by a
  `google-chrome --version` preflight.
- Coverage floors added (modest by design): backend
  `uv run pytest -q --cov=src --cov-fail-under=84` (actual 85.37%); frontend
  vitest thresholds lines 86 / branches 78 / functions 81 / statements 84
  (actual 87.0 / 79.7 / 82.9 / 85.1).
- Changed-lines diff-cover gate is **not** configured; it remains the optional
  next step (`diff-cover coverage.xml --compare-branch=origin/main`).

### Remaining gaps closed

- Backend: conflicting explicit `publisher_key` priority; corrupt FTS shadow
  table reported unavailable; empty-case index rebuild preserves other cases.
  The corrupted-index test exposed a defect fixed in `src/storage/search.py`
  (the probe checked `sqlite_master` presence but not FTS5 shadow tables).
- Frontend: CaseExplorer error+retry and empty list; Dashboard list-read error
  and empty state; run-history scroll region reachable in the Tab order;
  RFC 5987 `filename*` download header implemented in `api.ts` and tested.
- Fixed a race in a `ChangesTab` test (URL replaced before the run-changes
  query fired) that flaked under CPU contention.

### Still open / not done

- `MonitoringCenter` has no arrow-key tab contract (plain buttons with
  `aria-selected`); no test added.
- `Dashboard` destructures only `data` from `getMonitoringSummary`, so a
  rejected summary read is not shown as an error — a production limitation,
  left documented rather than asserted as correct.
- `CaseExplorer` error banner has no `role="alert"`.
- Changed-lines coverage gate (above).

### Final state

| Suite | Baseline | Now |
| --- | --- | --- |
| Backend test functions | 747 | **646** |
| `uv run pytest -q` | 1033 passed | **972 passed, 7 deselected** |
| Backend coverage | 86% | **85.37%** |
| Frontend vitest tests | 674 (2 failing) | **552 passed** |
| Playwright (all engines) | n/a | **391 passed, 7 skipped** |

Local cleanup: removed the stale root `node_modules/` caches and the abandoned
`frontend/pnpm-*` files (repo tracks `package-lock.json`); root `.gitignore`
now ignores `node_modules/`, `.vite/`, `.vitest-cache/`. No Docker artifacts
belonged to this repository, so nothing was pruned.

## Round 4 — dependency security and the last a11y/error items

### Vite / JavaScript advisories

`npm audit` against the tracked `package-lock.json` reported 26 advisories
(2 critical, 12 high, 10 moderate, 2 low), including:

- `vite` 7.3.1 (critical): path traversal in optimized-deps `.map` handling,
  `server.fs.deny` bypass with queries, arbitrary file read via the dev-server
  WebSocket — fixed in 7.3.8;
- `react-router` / `react-router-dom` 7.13.1 (high): RSC `turbo-stream`
  deserialization RCE and related — bumped to 7.18.8;
- transitive `esbuild`, `postcss`, `brace-expansion`, `nanoid`, `js-yaml`,
  `browserslist`, `flatted`, ….

`npm ci` then `npm audit fix` updated only `package-lock.json` (65 packages,
no `package.json` range change). `npm audit` now reports **0 vulnerabilities**;
CI runs `npm audit --audit-level=high`.

### Python advisories

`pip-audit` over `uv export` reported **206 advisories in 22 packages**.
A blanket `uv lock --upgrade` (132 packages: FastAPI 0.168, Starlette 1.10,
SQLAlchemy 2.1, Typer 0.29, OpenAI 3.73, Pydantic 2.14, Ruff 0.17…) was tried
and reverted: it broke the two `app.routes` inventory tests and surfaced 252
Ruff-default errors, so it belongs to a separate upgrade. Instead, staged
package-scoped upgrades cleared every advisory with the existing app surface:

- requests 2.34.2, urllib3 2.8.1, certifi, idna, pygments 2.21, aiohttp 3.14.5,
  lxml 6.2.1, soupsieve 4.1.5, geopy 2.5, anyio 4.14.2, yarl 1.25.1;
- black 26.12, filelock 4.6.2, fsspec 2026.9, multidict 7.3, lxml-html-clean
  0.4.8, langchain-core 1.9.5, langgraph-checkpoint 4.4.1, langgraph-sdk
  0.4.17, langsmith 0.18;
- langgraph 1.3.4 (removes orjson, whose advisories had no fix);
- litellm 1.114.1 (+ pydantic 2.14.4, boto3, tiktoken);
- fastapi 0.168.3 + starlette 1.11.0 (+ opentelemetry-api).

`pip-audit` now reports **no known vulnerabilities**; CI runs `uv export` +
`uvx pip-audit`. FastAPI 0.168 nests included routers behind an
`_IncludedRouter`, so the two route-inventory tests (`tests/test_http_api.py`,
`tests/test_e03_inspector_readers.py`) now read `app.openapi()["paths"]`
instead of `app.routes`; their behaviour assertions are unchanged.

### Remaining a11y / error items

- `MonitoringCenter` tabs: roving `tabIndex`, ArrowLeft/ArrowRight (wrapping),
  Home/End, selection follows focus; test asserts the keyboard path.
- `Dashboard`: a rejected `getMonitoringSummary` renders an explicit
  `role="alert"` error instead of case-derived/zero health values.
- `CaseExplorer`: list-error banner is `role="alert"`; test asserts alert +
  Refresh recovery.

### Changed-lines coverage gate

CI backend now writes `coverage.xml` and, on pull requests, runs
`uvx diff-cover coverage.xml --compare-branch=origin/<base> --fail-under=85`.

### Final state (round 4)

| Suite | Baseline | Now |
| --- | --- | --- |
| Frontend vitest tests | 674 (2 failing) | **554 passed** |
| `npm audit` | 26 (2 critical) | **0** |
| `pip-audit` | 206 in 22 packages | **0** |
| Backend `uv run pytest -q` | 1033 passed | **972 passed, 7 deselected** |
| Backend coverage | 86% | **85.37%** (floor 84, PR changed-lines 85) |
| Frontend coverage | 87.23% / 79.83% branches | **86.96% / 79.78%** |
| Playwright, all engines | not proven | **391 passed, 7 skipped** |



