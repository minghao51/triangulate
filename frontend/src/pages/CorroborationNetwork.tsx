import React, { useCallback, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { Claim, Evidence, Party, VerificationStatus } from '../types/backend-models';
import { getClaimsForCase, getEvidenceForCase, getPartiesForCase } from '../services/api';
import { buildClaimEvidenceUrl, buildInspectorUrl } from '../services/deep-links';
import { NetworkGraph, type NodeType } from '../components/data-visualization/NetworkGraph';
import {
  DEFAULT_GRAPH_FILTERS,
  GRAPH_EDGE_LABELS,
  GRAPH_EDGE_STYLES,
  GRAPH_EDGE_TYPES,
  GRAPH_NODE_TYPES,
  GRAPH_NODE_TYPE_LABELS,
  GRAPH_STATUSES,
  GRAPH_STATUS_LABELS,
  buildGraphExport,
  buildGraphModel,
  isFilteredGraph,
  type GraphEdgeType,
  type GraphFilters,
} from '../components/data-visualization/graph-model';
import { relationLabel } from '../components/inspector/inspector-utils';
import Card, { CardHeader, CardTitle, CardBody } from '../components/design-system/Card';
import Badge from '../components/design-system/Badge';
import Button from '../components/design-system/Button';
import './CorroborationNetwork.css';

interface StanceBasis {
  kind: 'model-derived' | 'recorded' | 'unknown';
  label: string;
  origin: string;
}

/**
 * Recorded basis of a party stance. `isModelInferred` is the only recorded
 * provenance flag, and it is not a human-review marker: a missing flag stays
 * "Origin not recorded" instead of being inferred, and a stance is never
 * rendered as verified or true.
 */
const describeStanceBasis = (party: { isModelInferred?: boolean }): StanceBasis => {
  if (typeof party.isModelInferred !== 'boolean') {
    return { kind: 'unknown', label: 'Stance basis not recorded', origin: 'Origin not recorded' };
  }
  return party.isModelInferred
    ? { kind: 'model-derived', label: 'Model-derived stance', origin: 'Origin: model-derived record' }
    : { kind: 'recorded', label: 'Recorded stance', origin: 'Origin: recorded party record' };
};

const MAX_LISTED_RELATIONSHIPS = 60;

const toggleValue = <T,>(values: T[], value: T): T[] =>
  values.includes(value) ? values.filter((item) => item !== value) : [...values, value];

/** Missing numbers stay unavailable; they are never rendered as zero. */
const scoreText = (value: number | null | undefined): string =>
  typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : 'Unavailable';

type BadgeVariant = 'confirmed' | 'probable' | 'alleged' | 'contested' | 'debunked' | 'neutral';

/**
 * Badge tone for a recorded status. `unknown` is a recorded-but-unknown status,
 * so it takes the neutral tone instead of borrowing a verification colour.
 */
const BADGE_VARIANTS: Record<VerificationStatus, BadgeVariant> = {
  confirmed: 'confirmed',
  probable: 'probable',
  alleged: 'alleged',
  contested: 'contested',
  debunked: 'debunked',
  unknown: 'neutral',
};

const badgeVariantForStatus = (status: VerificationStatus | null): BadgeVariant =>
  status ? BADGE_VARIANTS[status] : 'neutral';

export const CorroborationNetwork: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const [filters, setFilters] = useState<GraphFilters>(DEFAULT_GRAPH_FILTERS);
  const [selection, setSelection] = useState<{ nodeId: string; nodeType: NodeType } | null>(null);

  // Fetch case data
  const claimsQuery = useQuery({
    queryKey: ['claims', id],
    queryFn: () => getClaimsForCase(id || ''),
    enabled: !!id,
    refetchInterval: 15000, // 15s polling
  });

  const evidenceQuery = useQuery({
    queryKey: ['evidence', id],
    queryFn: () => getEvidenceForCase(id || ''),
    enabled: !!id,
    refetchInterval: 15000,
  });

  const partiesQuery = useQuery({
    queryKey: ['parties', id],
    queryFn: () => getPartiesForCase(id || ''),
    enabled: !!id,
    refetchInterval: 15000,
  });

  const {
    data: claims = [],
    isLoading: claimsLoading,
    error: claimsError,
    refetch: refetchClaims,
  } = claimsQuery;
  const {
    data: evidence = [],
    isLoading: evidenceLoading,
    error: evidenceError,
    refetch: refetchEvidence,
  } = evidenceQuery;
  const {
    data: parties = [],
    isLoading: partiesLoading,
    error: partiesError,
    refetch: refetchParties,
  } = partiesQuery;

  const isLoading = claimsLoading || evidenceLoading || partiesLoading;
  // Any failed read makes the counts and the graph incomplete, so it is surfaced
  // as one unavailable state instead of a plausible-looking empty network.
  const error = claimsError ?? evidenceError ?? partiesError;

  const retryAll = useCallback(() => {
    void refetchClaims();
    void refetchEvidence();
    void refetchParties();
  }, [refetchClaims, refetchEvidence, refetchParties]);

  // The one graph model: it feeds the canvas, the node list, the relationship
  // list and the JSON export, so a filter can never change one but not another.
  const model = useMemo(
    () => buildGraphModel({ claims, evidence, parties, filters }),
    [claims, evidence, parties, filters]
  );

  const nodesById = useMemo(
    () => new Map(model.nodes.map((node) => [node.id, node])),
    [model.nodes]
  );

  // A filter change or a later read can remove the selected node. The selection
  // is only honoured while the graph still displays that node, so the inspector
  // and the canvas highlight can never outlive the node they describe.
  const visibleSelection = useMemo(() => {
    if (!selection) return null;
    const stillDisplayed = model.nodes.some(
      (node) => node.entityId === selection.nodeId && node.nodeType === selection.nodeType
    );
    return stillDisplayed ? selection : null;
  }, [selection, model]);

  // Find selected node data
  const selectedNodeData = useMemo(() => {
    if (!visibleSelection) return null;
    switch (visibleSelection.nodeType) {
      case 'claim':
        return claims.find((c) => c.id === visibleSelection.nodeId) ?? null;
      case 'evidence':
        return evidence.find((e) => e.id === visibleSelection.nodeId) ?? null;
      case 'party':
        return parties.find((p) => p.id === visibleSelection.nodeId) ?? null;
      default:
        return null;
    }
  }, [visibleSelection, claims, evidence, parties]);

  const selectedPartyBasis =
    visibleSelection?.nodeType === 'party' && selectedNodeData
      ? describeStanceBasis(selectedNodeData as Party)
      : null;

  const handleNodeClick = (nodeId: string, nodeType: NodeType) => {
    setSelection({ nodeId, nodeType });
  };

  const handleExport = () => {
    const payload = buildGraphExport(model, {
      caseId: id ?? null,
      generatedAt: new Date().toISOString(),
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `network-graph-${id ?? 'case'}-${Date.now()}.json`;
    link.rel = 'noopener';
    link.click();
    URL.revokeObjectURL(url);
  };

  const resetFilters = () => setFilters(DEFAULT_GRAPH_FILTERS);

  const filtered = isFilteredGraph(model);
  const caseIsEmpty =
    model.caseTotals.claims === 0 &&
    model.caseTotals.evidence === 0 &&
    model.caseTotals.parties === 0;
  const noNodesMatch = !caseIsEmpty && model.nodes.length === 0;
  const selectedNodeId = visibleSelection
    ? `${visibleSelection.nodeType}-${visibleSelection.nodeId}`
    : null;
  const listedRelationships = model.edges.slice(0, MAX_LISTED_RELATIONSHIPS);

  return (
    <div className="corroboration-network">
      <header className="network-header">
        <div className="network-header-text">
          <h1>Corroboration Network</h1>
          <p className="network-subtitle">
            Interactive visualization of claim-evidence-party relationships. Edges show the
            recorded effective relation; a reported-only or unresolved passage is never drawn as
            support.
          </p>
          <nav className="network-case-links" aria-label="Case links">
            <Link to={`/cases/${id}`}>Back to case overview</Link>
            <Link to={`/cases/${id}/claims`}>Open the claims view</Link>
            <Link to={`/cases/${id}/evidence`}>Open the evidence workbench</Link>
          </nav>
        </div>
        <div className="network-header-actions">
          <button
            type="button"
            className="network-refresh"
            onClick={retryAll}
            disabled={isLoading}
          >
            Refresh network data
          </button>
        </div>
      </header>

      {isLoading ? (
        <Card>
          <CardBody className="py-16">
            <div className="text-center text-[#9aa1b3]">Loading network data...</div>
          </CardBody>
        </Card>
      ) : error ? (
        <Card>
          <CardBody className="py-16">
            <div role="alert" className="text-center space-y-3">
              <div className="text-[#ff4757]">Network data is unavailable</div>
              <div className="text-sm text-[#9aa1b3]">
                {error instanceof Error && error.message
                  ? error.message
                  : 'Some case network data could not be loaded.'}
              </div>
              <div className="text-sm text-[#9aa1b3]">
                Counts, connections and the graph stay hidden until every read succeeds.
              </div>
              <Button variant="secondary" onClick={retryAll}>Retry</Button>
            </div>
          </CardBody>
        </Card>
      ) : (
        <>
          <div className="network-stats">
            <div className="network-stat">
              <span className="network-stat-label">Claims</span>
              <span className="network-stat-value network-stat-value--claim">{claims.length}</span>
            </div>
            <div className="network-stat">
              <span className="network-stat-label">Evidence</span>
              <span className="network-stat-value network-stat-value--evidence">{evidence.length}</span>
            </div>
            <div className="network-stat">
              <span className="network-stat-label">Parties</span>
              <span className="network-stat-value network-stat-value--party">{parties.length}</span>
            </div>
            <div className="network-stat">
              <span className="network-stat-label">Connections</span>
              <span className="network-stat-value network-stat-value--links">
                {model.counts.edges}
              </span>
              <span className="network-stat-note">
                {model.counts.edges} displayed of {model.caseTotals.passages} recorded{' '}
                {model.caseTotals.passages === 1 ? 'passage' : 'passages'}
              </span>
            </div>
          </div>

          <div className="network-workspace">
            {/* Graph first: at narrow widths it stays above the secondary panels. */}
            <section
              className="network-panel network-graph-panel"
              data-testid="network-graph-panel"
              aria-label="Corroboration graph"
            >
              {caseIsEmpty ? (
                <Card>
                  <CardBody className="py-16">
                    <div className="text-center text-[#9aa1b3]">
                      No claims, evidence or parties have been recorded for this case.
                    </div>
                  </CardBody>
                </Card>
              ) : noNodesMatch ? (
                <Card>
                  <CardBody className="py-16">
                    <div
                      className="network-no-match"
                      data-testid="network-no-match"
                      data-state="network-no-match"
                      role="status"
                    >
                      <div className="network-no-match-title">
                        No nodes match the current filters.
                      </div>
                      <p className="network-no-match-note">
                        {model.caseTotals.claims} claim(s), {model.caseTotals.evidence} evidence
                        record(s) and {model.caseTotals.parties} party record(s) are recorded for
                        this case. Nothing has been removed from the case by this view.
                      </p>
                      <button type="button" className="network-reset" onClick={resetFilters}>
                        Clear filters
                      </button>
                    </div>
                  </CardBody>
                </Card>
              ) : (
                <>
                  <NetworkGraph
                    model={model}
                    selectedNodeId={selectedNodeId}
                    onNodeClick={handleNodeClick}
                  />
                  <div className="network-node-list-panel">
                    <h2 className="network-panel-title">Nodes in view</h2>
                    <ul className="network-node-list" data-testid="network-node-list">
                      {model.nodes.map((node) => {
                        const isSelected =
                          visibleSelection?.nodeId === node.entityId &&
                          visibleSelection?.nodeType === node.nodeType;
                        return (
                          <li key={node.id}>
                            <button
                              type="button"
                              className={`network-node-button network-node-button--${node.nodeType}`}
                              aria-label={`Select ${node.nodeType} ${node.entityId}`}
                              aria-pressed={isSelected}
                              onClick={() => handleNodeClick(node.entityId, node.nodeType)}
                            >
                              <span className="network-node-button-type">{node.nodeType}</span>
                              <span className="network-node-button-label">{node.label}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </>
              )}
            </section>

            <section className="network-panel network-inspector-panel" aria-label="Selected node">
              {selectedNodeData && visibleSelection ? (
                <Card data-testid="network-inspector">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <span className="capitalize">{visibleSelection?.nodeType}</span>
                      {visibleSelection?.nodeType === 'party' ? (
                        <Badge variant="neutral">Party</Badge>
                      ) : (
                        <Badge
                          variant={badgeVariantForStatus(
                            (selectedNodeData as Claim | Evidence).verificationStatus
                          )}
                        >
                          {(selectedNodeData as Claim | Evidence).verificationStatus}
                        </Badge>
                      )}
                    </CardTitle>
                  </CardHeader>
                  <CardBody className="space-y-4">
                    {visibleSelection?.nodeType === 'claim' && (
                      <>
                        <div>
                          <div className="network-field-label">Claim</div>
                          <div className="network-field-value">{(selectedNodeData as Claim).text}</div>
                        </div>
                        <div className="network-field-grid">
                          <div>
                            <div className="network-field-label">Support</div>
                            <div className="network-field-value network-field-value--support">
                              {(selectedNodeData as Claim).supportCount}
                            </div>
                          </div>
                          <div>
                            <div className="network-field-label">Oppose</div>
                            <div className="network-field-value network-field-value--oppose">
                              {(selectedNodeData as Claim).opposeCount}
                            </div>
                          </div>
                          <div>
                            <div className="network-field-label">Controversy</div>
                            <div className="network-field-value">
                              {scoreText((selectedNodeData as Claim).controversyScore)}
                            </div>
                          </div>
                          <div>
                            <div className="network-field-label">Diversity</div>
                            <div className="network-field-value">
                              {(selectedNodeData as Claim).sourceDiversityCount}
                            </div>
                          </div>
                        </div>
                        <div>
                          <div className="network-field-label">Recorded links</div>
                          <ul className="network-link-list">
                            <li>
                              <Link
                                to={buildClaimEvidenceUrl(id!, (selectedNodeData as Claim).id)}
                                className="network-link"
                              >
                                Open claim in the evidence inspector
                              </Link>
                            </li>
                            {(selectedNodeData as Claim).evidence.map((link) => (
                              <li key={link.id} className="network-link-row">
                                <Link
                                  to={buildInspectorUrl(id!, { evidenceId: link.id })}
                                  className="network-link"
                                >
                                  Link {link.id}
                                </Link>
                                <span className="network-link-relation">
                                  {relationLabel(link.effectiveRelation ?? 'uncertain')}
                                </span>
                                {link.relation &&
                                  link.relation !== (link.effectiveRelation ?? 'uncertain') && (
                                    <span className="network-diagnostic">
                                      Raw stored value (diagnostic): {link.relation}
                                    </span>
                                  )}
                              </li>
                            ))}
                          </ul>
                          {(selectedNodeData as Claim).evidence.length === 0 && (
                            <div className="network-note">
                              No evidence links are recorded for this claim.
                            </div>
                          )}
                        </div>
                      </>
                    )}

                    {visibleSelection?.nodeType === 'evidence' && (
                      <>
                        <div>
                          <div className="network-field-label">Title</div>
                          <div className="network-field-value">
                            {(selectedNodeData as Evidence).title || 'Untitled'}
                          </div>
                        </div>
                        {(selectedNodeData as Evidence).publisher && (
                          <div>
                            <div className="network-field-label">Publisher</div>
                            <div className="network-field-value">
                              {(selectedNodeData as Evidence).publisher}
                            </div>
                          </div>
                        )}
                        {(selectedNodeData as Evidence).originUrl && (
                          <div>
                            <div className="network-field-label">Source</div>
                            <a
                              href={(selectedNodeData as Evidence).originUrl || undefined}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="network-link break-all"
                            >
                              {(selectedNodeData as Evidence).originUrl}
                            </a>
                          </div>
                        )}
                        {(selectedNodeData as Evidence).rawVerificationStatus && (
                          <div>
                            <div className="network-field-label">Recorded status text</div>
                            <div className="network-field-value">
                              {(selectedNodeData as Evidence).rawVerificationStatus}
                            </div>
                          </div>
                        )}
                        <div className="network-field-grid">
                          <div>
                            <div className="network-field-label">Source type</div>
                            <div className="network-field-value capitalize">
                              {(selectedNodeData as Evidence).sourceType}
                            </div>
                          </div>
                          <div>
                            <div className="network-field-label">Linked claims</div>
                            <div className="network-field-value">
                              {(selectedNodeData as Evidence).linkedClaims.length}
                            </div>
                          </div>
                        </div>
                        <div>
                          <div className="network-field-label">Recorded links</div>
                          <ul className="network-link-list">
                            <li>
                              <Link
                                to={buildInspectorUrl(id!, {
                                  evidenceId: (selectedNodeData as Evidence).id,
                                })}
                                className="network-link"
                              >
                                Open evidence in the inspector
                              </Link>
                            </li>
                            {(selectedNodeData as Evidence).linkedClaims.map((claimId) => (
                              <li key={claimId}>
                                <Link
                                  to={buildClaimEvidenceUrl(id!, claimId)}
                                  className="network-link"
                                >
                                  Claim {claimId}
                                </Link>
                              </li>
                            ))}
                          </ul>
                          {(selectedNodeData as Evidence).linkedClaims.length === 0 && (
                            <div className="network-note">
                              No claim links are recorded for this evidence.
                            </div>
                          )}
                        </div>
                      </>
                    )}

                    {visibleSelection?.nodeType === 'party' && (
                      <>
                        <div>
                          <div className="network-field-label">Name</div>
                          <div className="network-field-value">{(selectedNodeData as Party).name}</div>
                        </div>
                        {(selectedNodeData as Party).description && (
                          <div>
                            <div className="network-field-label">Description</div>
                            <div className="network-field-value">
                              {(selectedNodeData as Party).description}
                            </div>
                          </div>
                        )}
                        <div className="network-field-grid">
                          <div>
                            <div className="network-field-label">Stance</div>
                            <div className="network-field-value capitalize">
                              {(selectedNodeData as Party).overallStance ?? 'not recorded'}
                            </div>
                            {selectedPartyBasis && (
                              <>
                                <div
                                  className={`network-note stance-basis stance-basis--${selectedPartyBasis.kind}`}
                                >
                                  {selectedPartyBasis.label}
                                </div>
                                <div className="network-note stance-origin">
                                  {selectedPartyBasis.origin}
                                </div>
                              </>
                            )}
                          </div>
                          <div>
                            <div className="network-field-label">Claims</div>
                            <div className="network-field-value">
                              {(selectedNodeData as Party).associatedClaimsCount}
                            </div>
                          </div>
                        </div>
                        {(selectedNodeData as Party).aliases.length > 0 && (
                          <div>
                            <div className="network-field-label">Aliases</div>
                            <div className="flex flex-wrap gap-1">
                              {(selectedNodeData as Party).aliases.map((alias, index) => (
                                <Badge key={`${alias}-${index}`} variant="neutral" size="sm">
                                  {alias}
                                </Badge>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </CardBody>
                </Card>
              ) : (
                <Card>
                  <CardBody className="py-16">
                    <div className="text-center text-[#6c7385]">
                      <div className="text-4xl mb-3">🔍</div>
                      <div className="text-sm">Select a node to view details</div>
                    </div>
                  </CardBody>
                </Card>
              )}
            </section>

            <section
              className="network-panel network-relationships-panel"
              aria-label="Relationships in view"
            >
              <Card>
                <CardHeader>
                  <CardTitle>Relationships in view</CardTitle>
                </CardHeader>
                <CardBody>
                  {model.edges.length === 0 ? (
                    <p className="network-note">
                      No relationship matches the current filters. The export contains the same
                      empty set.
                    </p>
                  ) : (
                    <ul className="network-relationship-list" data-testid="network-relationship-list">
                      {listedRelationships.map((edge) => {
                        const source = nodesById.get(edge.source);
                        const target = nodesById.get(edge.target);
                        return (
                          <li
                            key={edge.id}
                            className="network-relationship"
                            data-relation={edge.type}
                          >
                            <span
                              className={`network-relationship-reading network-relationship-reading--${edge.type}`}
                            >
                              {edge.label}
                            </span>
                            <span className="network-relationship-endpoints">
                              {source ? `${source.nodeType}: ${source.label}` : edge.source}
                              {' → '}
                              {target ? `${target.nodeType}: ${target.label}` : edge.target}
                            </span>
                            {edge.inferred && (
                              <span className="network-relationship-inferred">
                                Inferred from a lexical match on the claim text — not a recorded
                                relationship and not proof of independence.
                              </span>
                            )}
                            {edge.diagnostic?.rawRelation && (
                              <span className="network-diagnostic">
                                Raw stored value (diagnostic): {edge.diagnostic.rawRelation}
                              </span>
                            )}
                            {edge.diagnostic?.note && (
                              <span className="network-relationship-note">
                                {edge.diagnostic.note}
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {model.edges.length > MAX_LISTED_RELATIONSHIPS && (
                    <p className="network-note">
                      Showing the first {MAX_LISTED_RELATIONSHIPS} of {model.edges.length}{' '}
                      relationships. The JSON export contains every displayed relationship.
                    </p>
                  )}
                </CardBody>
              </Card>
            </section>

            <section className="network-panel network-legend-panel" aria-label="Legend">
              <Card data-testid="network-legend">
                <CardHeader>
                  <CardTitle>Legend</CardTitle>
                </CardHeader>
                <CardBody className="network-legend">
                  {GRAPH_NODE_TYPES.map((nodeType) => (
                    <div key={nodeType} className="network-legend-row">
                      <div
                        className={`network-legend-swatch network-legend-swatch--${nodeType}`}
                      />
                      <span>{GRAPH_NODE_TYPE_LABELS[nodeType]}</span>
                    </div>
                  ))}
                  <hr className="network-legend-rule" />
                  {GRAPH_EDGE_TYPES.map((edgeType) => (
                    <div key={edgeType} className="network-legend-row">
                      <div
                        className={`network-legend-edge network-legend-edge--${edgeType}`}
                        style={{
                          background: GRAPH_EDGE_STYLES[edgeType].dashed
                            ? 'transparent'
                            : GRAPH_EDGE_STYLES[edgeType].color,
                          borderTop: GRAPH_EDGE_STYLES[edgeType].dashed
                            ? `2px dashed ${GRAPH_EDGE_STYLES[edgeType].color}`
                            : 'none',
                        }}
                      />
                      <span>{GRAPH_EDGE_STYLES[edgeType].label}</span>
                    </div>
                  ))}
                  {/* Reading rule: legend and caveat are read together. */}
                  <hr className="network-legend-rule" />
                  <p className="network-reading-rule" role="note">
                    A shared edge is not independent proof. Graph shape alone supports no
                    independence or completion claim.
                  </p>
                </CardBody>
              </Card>
            </section>

            {/* Secondary: the controls. Below the graph and selected evidence. */}
            <section
              className="network-panel network-filters-panel"
              aria-label="Graph filters"
              data-testid="network-filters"
            >
              <Card>
                <CardHeader>
                  <CardTitle>Filters</CardTitle>
                </CardHeader>
                <CardBody className="network-filters">
                  <fieldset className="network-fieldset">
                    <legend>Node types</legend>
                    {GRAPH_NODE_TYPES.map((nodeType) => (
                      <label key={nodeType} className="network-check">
                        <input
                          type="checkbox"
                          checked={filters.nodeTypes.includes(nodeType)}
                          onChange={() =>
                            setFilters((previous) => ({
                              ...previous,
                              nodeTypes: toggleValue(previous.nodeTypes, nodeType),
                            }))
                          }
                        />
                        <span>{GRAPH_NODE_TYPE_LABELS[nodeType]}</span>
                      </label>
                    ))}
                  </fieldset>

                  <fieldset className="network-fieldset">
                    <legend>Verification status</legend>
                    {GRAPH_STATUSES.map((status) => (
                      <label key={status} className="network-check">
                        <input
                          type="checkbox"
                          checked={filters.verificationStatuses.includes(status)}
                          onChange={() =>
                            setFilters((previous) => ({
                              ...previous,
                              verificationStatuses: toggleValue(
                                previous.verificationStatuses,
                                status
                              ),
                            }))
                          }
                        />
                        <span>{GRAPH_STATUS_LABELS[status]}</span>
                      </label>
                    ))}
                  </fieldset>

                  <fieldset className="network-fieldset">
                    <legend>Relationship types</legend>
                    {GRAPH_EDGE_TYPES.map((edgeType: GraphEdgeType) => (
                      <label key={edgeType} className="network-check">
                        <input
                          type="checkbox"
                          checked={filters.edgeTypes.includes(edgeType)}
                          onChange={() =>
                            setFilters((previous) => ({
                              ...previous,
                              edgeTypes: toggleValue(previous.edgeTypes, edgeType),
                            }))
                          }
                        />
                        <span>{GRAPH_EDGE_LABELS[edgeType]}</span>
                      </label>
                    ))}
                  </fieldset>

                  <div className="network-range">
                    <label htmlFor="network-min-connections">Minimum connections</label>
                    <input
                      id="network-min-connections"
                      type="range"
                      min="0"
                      max="10"
                      value={filters.minConnections || 0}
                      onChange={(event) =>
                        setFilters((previous) => ({
                          ...previous,
                          minConnections: parseInt(event.target.value, 10),
                        }))
                      }
                    />
                    <output htmlFor="network-min-connections">
                      {filters.minConnections || 0}+
                    </output>
                  </div>

                  <div className="network-export">
                    <button type="button" className="network-export-button" onClick={handleExport}>
                      Export data (JSON)
                    </button>
                    <p className="network-export-scope" data-testid="network-export-scope">
                      {filtered
                        ? `Filtered export: ${model.counts.nodes} node(s) and ${model.counts.edges} edge(s) currently shown.`
                        : `Unfiltered export: ${model.counts.nodes} node(s) and ${model.counts.edges} edge(s) recorded.`}
                    </p>
                    <button type="button" className="network-reset" onClick={resetFilters}>
                      Reset filters
                    </button>
                  </div>
                </CardBody>
              </Card>
            </section>
          </div>
        </>
      )}
    </div>
  );
};

export default CorroborationNetwork;
