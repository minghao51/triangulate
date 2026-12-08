# A03 — Historical selector guard on every case route

**Proposed · P1 · S–M · Wave 1.** [Bundle specification](../20261204-application-audit-remediation-specification.md). No snapshot support or new endpoint is implied.

## Evidence and edit surface

A Chromium visit to `/cases/:id/pipeline?snapshot=…` retained the selector and showed current attempts. Pipeline, Network, Sources and Narratives are top-level case routes outside the guarded wildcard workspace. Read [route registry](../../../frontend/src/app/routes.tsx), [case route decision](../../../frontend/src/pages/CaseIntelligenceCenter.tsx), [deep-link helpers](../../../frontend/src/services/deep-links.ts), and [historical-reader contract](../20261123-web-app-refinement-contracts.md).

## Implementation contract

- Apply one consistent route-level selector decision to every case view, including the four dedicated routes, **before mounting data readers or their pollers**. Use existing history/validation semantics. Keep valid unsupported pins visible as an explicit unavailable state with an **Open current view** link; invalid, empty, duplicate/conflicting or otherwise unusable selectors use the existing invalid-history semantics.
- The explicit escape removes the pin via existing canonicalization and preserves valid browse state for that destination. Back, forward, reload, and direct link must not bypass the guard. No fetch of current case/view data while blocked, including prefetched equivalents; shell-only non-case chrome is allowed.
- Preserve existing snapshot-aware and frozen-report selection, citation redirects and snapshot/citation conflict choices. Do not add support to current-only API readers or strip pins globally. Read R02's delivered tests before adjusting shared helpers.

## Regression and acceptance

Exercise app-level routing with a memory router equivalent **and** one real mocked browser journey. Matrix: each of the four routes × plain, valid unsupported, invalid/blank and conflicting selector. For blocked states assert requested URL still carries the pin, the explanation and escape are visible, and there are no current case/view reads or polling. After clicking the escape, assert canonical unpinned URL and intended read. Verify at least one snapshot-aware evidence deep link, citation conflict and pinned report still use their intended source. Run focused deep-link, workspace and browser tests; use request assertions, not just text.
