import React, { useEffect, useMemo } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { viewFromPathSegment } from '../services/deep-links';
import {
  CASE_VIEW_LABELS,
  decideCaseRoute,
  type BlockingCaseRouteDecision,
  type CaseRouteDecision,
} from './case-route-decision';
import './case-route-guard.css';

/** Short, stable rendering of an observation ID inside gate copy. */
function shortenSnapshotId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…` : value;
}

interface CaseRouteGateProps {
  decision: BlockingCaseRouteDecision;
  label: string;
}

/**
 * The historical/current boundary state. Only the explicit link removes the
 * historical selector; the gate itself never mutates the URL.
 */
const CaseRouteGate: React.FC<CaseRouteGateProps> = ({ decision, label }) => {
  if (decision.kind === 'unsupported-history') {
    return (
      <div className="case-history-unavailable" role="alert">
        <AlertTriangle size={24} />
        <div>
          <h3>Unsupported historical view</h3>
          <p>
            The {label} view only shows current data. This link carries a frozen snapshot
            selector ({decision.snapshotId}), so live data is not shown here.
          </p>
          <div className="case-history-actions">
            <Link className="case-history-link" to={decision.openCurrentHref}>
              Open current {label}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (decision.kind === 'invalid-history') {
    return (
      <div className="case-history-unavailable" role="alert">
        <AlertTriangle size={24} />
        <div>
          <h3>Invalid historical selector</h3>
          <p>
            {decision.reason} The {label} view therefore does not render live data for this
            link, and the selector is not deleted for you.
          </p>
          <div className="case-history-actions">
            <Link className="case-history-link" to={decision.openCurrentHref}>
              Open current {label}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="case-history-unavailable" role="alert">
      <AlertTriangle size={24} />
      <div>
        <h3>Snapshot and citation selectors conflict</h3>
        <p>
          This link pins observation {shortenSnapshotId(decision.snapshotId)} and also names a
          frozen citation. A citation is frozen by its own ID, so it proves nothing about that
          observation: neither is loaded here. Choose which one you meant.
        </p>
        <div className="case-history-actions">
          <Link className="case-history-link" to={decision.keepSnapshotHref}>
            Keep snapshot {shortenSnapshotId(decision.snapshotId)}
          </Link>
          <Link className="case-history-link" to={decision.citationHref}>
            Open frozen citation by ID
          </Link>
        </div>
      </div>
    </div>
  );
};

export { CaseRouteGate };

interface CaseRouteBoundaryProps {
  children: React.ReactNode;
}

/**
 * Route-level guard for every case route. The child page element is only
 * rendered when the decision is an ordinary view, so no page module, reader or
 * poller observes a blocked URL.
 */
export const CaseRouteBoundary: React.FC<CaseRouteBoundaryProps> = ({ children }) => {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  const segments = location.pathname.split('/').filter(Boolean);
  const view = viewFromPathSegment(segments.length > 2 ? segments[2] : '');
  const routeParams = useMemo(
    () => new URLSearchParams(location.search),
    [location.search]
  );
  const decision: CaseRouteDecision = useMemo(
    () => (id && view ? decideCaseRoute(id, view, routeParams) : { kind: 'view' }),
    [id, view, routeParams]
  );

  useEffect(() => {
    if (decision.kind !== 'redirect-citation') return;
    navigate(decision.href, { replace: true });
  }, [decision, navigate]);

  if (!id || !view || decision.kind === 'view') {
    return <>{children}</>;
  }

  if (decision.kind === 'redirect-citation') {
    // Never mount a destination page while its one legacy redirect is pending.
    return (
      <div className="case-route-gate" role="status">
        Opening the frozen citation on the evidence view…
      </div>
    );
  }

  return (
    <div className="case-route-gate">
      <CaseRouteGate decision={decision} label={CASE_VIEW_LABELS[view]} />
    </div>
  );
};
