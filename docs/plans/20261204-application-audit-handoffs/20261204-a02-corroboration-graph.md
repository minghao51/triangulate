# A02 — Corroboration graph truth and controls

**Proposed · P1 semantics, P2 interactions · M · Wave 1.** [Bundle specification](../20261204-application-audit-remediation-specification.md). Land the semantics fix first; the controls/layout increment need not delay it.

## Evidence and edit surface

Synthetic graph JSON exported a green animated support edge from raw `supports` even though the effective API relation was `reported_by`. Toggling Evidence off left the exported graph unchanged. The outer image-export button displays a placeholder alert. Read [graph component](../../../frontend/src/components/data-visualization/NetworkGraph.tsx), [network page](../../../frontend/src/pages/CorroborationNetwork.tsx), [API mapping](../../../src/http/mappers.py), and [browser screen gate](../../../frontend/tests/gate/core-screens.spec.ts).

## Implementation contract

1. Map the API's effective relation by exact vocabulary, not raw text or substring. Effective support/contradiction can use their existing distinct styles, but `reported_by`, unknown, absent and uncertain must not become support/opposition. Keep raw relation only as a labeled diagnostic. Label lexical party mentions as inferred; do not present them as persisted relationships or proof of independence. Format badges from actual statuses and display missing scores as unavailable, not zero.
2. Render and export the same filtered nodes and edges. A filter or an updated poll changes the displayed graph; removed nodes leave no dangling edges or stale selected inspector. Do not add locally drawn edges to an evidence export. Preserve useful viewport or node positions where practical without giving controls a second source of truth.
3. Remove **Export Image** rather than ship an inert control. Keep **Export data (JSON)** honest and explicit about filtered scope. Export only intended graph fields; avoid dumping entire inspector DTOs by default. Defer real image export unless separately scoped.
4. Style a usable canvas with a measurable area and responsive controls. At narrow widths, put graph/selected evidence before secondary filters; preserve legend and keyboard access. Keep attribution and case links; keep empty/unavailable states distinct from a filter that matches no nodes.

## Regression and acceptance

Mock conflicting raw/effective relations and assert style/type, labels and JSON export for support, contradiction, reported-only and missing effective relation. In the browser select a node, toggle its type off, verify it and its incident edges disappear from canvas **and** export, then restore it. Replace query data during a session; verify visible graph updates, including stale inspector cleanup. Check a non-empty canvas, focus, filter labels and selected state at 375px and desktop. A screenshot or heading-only gate is not sufficient. Run focused Vitest and an isolated Chromium journey plus `npm run check`. Record separate semantic and presentation evidence if split.
