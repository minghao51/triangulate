import {
  buildInspectorUrl,
  buildViewHref,
  CHANGES_PARAMS,
  INSPECTOR_PARAMS,
  isHistoricalView,
  parseAdHocChangesSelection,
  readSnapshotSelector,
  sanitizeViewUrl,
  stripHistoricalSelector,
  type CaseViewId,
} from '../services/deep-links';

/**
 * A03 — one route-level historical selector decision for every case view.
 *
 * `decideCaseRoute` is the single decision used by the case workspace and by the
 * route boundary that wraps every case route. It runs before a page (and any of
 * its data readers or pollers) is mounted, so a frozen link can never briefly
 * render live data. The boundary and the workspace share both this decision and
 * the gate that explains it.
 */

/**
 * The citation redirect, the historical gate and the allowlist canonicalisation
 * are alternatives, never independent effects: only one of them acts on a given
 * URL, so a redirect can never strip a snapshot and no gate can be undone by a
 * rewrite that races it.
 */
export type CaseRouteDecision =
  | { kind: 'view' }
  /** A current-only view carries a `snapshot`: render the gate, mount nothing. */
  | { kind: 'unsupported-history'; snapshotId: string; openCurrentHref: string }
  /** `snapshot` is empty, oversized or ambiguous: unavailable, never live data. */
  | { kind: 'invalid-history'; reason: string; openCurrentHref: string }
  /** Evidence with both a pin and a citation: two explicit user choices only. */
  | {
      kind: 'citation-conflict';
      snapshotId: string;
      keepSnapshotHref: string;
      citationHref: string;
    }
  /** A legacy citation-only link: one `replace` redirect to Evidence. */
  | { kind: 'redirect-citation'; href: string };

export type BlockingCaseRouteDecision = Extract<
  CaseRouteDecision,
  { kind: 'unsupported-history' | 'invalid-history' | 'citation-conflict' }
>;

/**
 * Classify one case-workspace URL into exactly one of those outcomes.
 *
 * Historical selectors are never dropped to reveal live data, a citation is
 * never forwarded as proof of a pinned observation, and only an allowlist-valid
 * citation is ever encoded into a destination.
 */
export function decideCaseRoute(
  caseId: string,
  view: CaseViewId,
  routeParams: URLSearchParams
): CaseRouteDecision {
  // "Open current": strip both historical selectors and keep only this view's
  // valid browse state, so the escape can never resurrect the citation redirect.
  const openCurrentParams = stripHistoricalSelector(routeParams);
  openCurrentParams.delete(INSPECTOR_PARAMS.citation);
  const openCurrentHref = buildViewHref(caseId, view, openCurrentParams);

  // Validate the citation through the evidence allowlist: only this value is
  // encoded into another route, never the raw query string.
  const citationId = sanitizeViewUrl('evidence', routeParams).params.get(
    INSPECTOR_PARAMS.citation
  );

  const snapshot = readSnapshotSelector(routeParams);
  if (snapshot.state === 'invalid' || snapshot.state === 'conflicting') {
    return {
      kind: 'invalid-history',
      reason: snapshot.reason ?? 'The snapshot selector is not usable.',
      openCurrentHref,
    };
  }

  const snapshotId = snapshot.snapshotId;
  if (snapshotId) {
    // A current-only reader must never reinterpret a frozen link as live data.
    if (!isHistoricalView(view)) {
      return { kind: 'unsupported-history', snapshotId, openCurrentHref };
    }
    // A citation is frozen by its own ID and cannot prove membership of the
    // pinned observation, so neither selector is read until the operator picks.
    if (view === 'evidence' && citationId) {
      const keepSnapshotParams = new URLSearchParams(routeParams);
      keepSnapshotParams.delete(INSPECTOR_PARAMS.citation);
      return {
        kind: 'citation-conflict',
        snapshotId,
        keepSnapshotHref: buildViewHref(caseId, 'evidence', keepSnapshotParams),
        citationHref: buildInspectorUrl(caseId, { citationId }),
      };
    }
    // Evidence/Changes keep the pin and the rest of their allowlisted state.
    return { kind: 'view' };
  }

  // No explicit snapshot selector: a legacy citation-only link still lands on the
  // evidence inspector once. A historical destination that names its own context —
  // an explicit ad-hoc mode or a `baselineSnapshot`/`targetSnapshot` pair, complete
  // or not — stays where it is and drops the stray citation instead, so an
  // incomplete selection can be corrected instead of being destroyed.
  if (!citationId || view === 'evidence') return { kind: 'view' };
  if (view === 'changes' && changesNamesOwnHistory(routeParams)) {
    return { kind: 'view' };
  }
  return { kind: 'redirect-citation', href: buildInspectorUrl(caseId, { citationId }) };
}

/**
 * Changes is a historical view: an ad-hoc mode or either side of an explicit
 * comparison pair is the operator's own frozen context, so a stray citation must
 * not redirect away from it. Presence (not validity) counts, so an incomplete or
 * blank selection stays visible for correction.
 */
function changesNamesOwnHistory(params: URLSearchParams): boolean {
  const adHoc = parseAdHocChangesSelection(params);
  return (
    adHoc.active ||
    adHoc.baselineSnapshotId !== null ||
    adHoc.targetSnapshotId !== null ||
    params.has(CHANGES_PARAMS.baselineSnapshot) ||
    params.has(CHANGES_PARAMS.targetSnapshot)
  );
}

/** Display label per destination; the escape names the view it opens. */
export const CASE_VIEW_LABELS: Record<CaseViewId, string> = {
  overview: 'Overview',
  search: 'Search',
  evidence: 'Evidence',
  claims: 'Claims',
  compare: 'Compare',
  sources: 'Sources',
  parties: 'Parties',
  map: 'Map',
  timeline: 'Timeline',
  network: 'Network',
  narratives: 'Narratives',
  exceptions: 'Exceptions',
  report: 'Report',
  changes: 'Changes',
  'run-history': 'Run history',
  pipeline: 'Pipeline',
};
