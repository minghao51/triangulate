import type {
  Claim,
  Evidence,
  Party,
  VerificationStatus,
} from '../../types/backend-models';
import type { NodeType } from './node-id';

/**
 * The corroboration graph's single source of truth (A02).
 *
 * One pure builder turns recorded case data plus the active filters into the
 * nodes and edges that the canvas draws *and* that the JSON export serialises,
 * so a filter can never change one without the other.
 *
 * Truth rules encoded here:
 * - the edge reading comes from the API's **effective** relation vocabulary, by
 *   exact match; the raw stored value is carried only as a labelled diagnostic;
 * - `reported_by`, `uncertain`, an absent relation and an unrecognised value are
 *   never styled as support or opposition;
 * - a lexical party mention is labelled as inferred, never as a recorded
 *   relationship or as proof of independence.
 */

export type GraphEdgeType =
  | 'supports'
  | 'contradicts'
  | 'reported_by'
  | 'uncertain'
  | 'unknown'
  | 'inferred_mention';

export interface GraphEdgeStyle {
  /** Short, non-promotional reading shown on the edge and in the legend. */
  label: string;
  color: string;
  animated: boolean;
  dashed: boolean;
}

/**
 * Distinct visual language per reading. Only an explicit support assessment
 * animates; nothing that is not support uses the support stroke.
 */
export const GRAPH_EDGE_STYLES: Record<GraphEdgeType, GraphEdgeStyle> = {
  supports: { label: 'Supports', color: '#00ff9d', animated: true, dashed: false },
  contradicts: { label: 'Contradicts', color: '#ff4757', animated: false, dashed: false },
  reported_by: { label: 'Reported by', color: '#6c7385', animated: false, dashed: false },
  uncertain: { label: 'Uncertain', color: '#ffb800', animated: false, dashed: true },
  unknown: { label: 'Unknown relation', color: '#8c93a5', animated: false, dashed: true },
  inferred_mention: { label: 'Inferred mention', color: '#a55eea', animated: false, dashed: true },
};

export const GRAPH_EDGE_TYPES: readonly GraphEdgeType[] = [
  'supports',
  'contradicts',
  'reported_by',
  'uncertain',
  'unknown',
  'inferred_mention',
];

export const GRAPH_NODE_TYPES: readonly NodeType[] = ['claim', 'evidence', 'party'];

export const GRAPH_STATUSES: readonly VerificationStatus[] = [
  'confirmed',
  'probable',
  'alleged',
  'contested',
  'debunked',
  'unknown',
];

/** Human labels for the node-type controls; no reading is implied. */
export const GRAPH_NODE_TYPE_LABELS: Record<NodeType, string> = {
  claim: 'Claim',
  evidence: 'Evidence',
  party: 'Party',
};

export const GRAPH_STATUS_LABELS: Record<VerificationStatus, string> = {
  confirmed: 'Confirmed',
  probable: 'Probable',
  alleged: 'Alleged',
  contested: 'Contested',
  debunked: 'Debunked',
  unknown: 'Unknown',
};

export const GRAPH_EDGE_LABELS: Record<GraphEdgeType, string> = {
  supports: 'Supports',
  contradicts: 'Contradicts',
  reported_by: 'Reported by',
  uncertain: 'Uncertain',
  unknown: 'Unknown relation',
  inferred_mention: 'Inferred mentions',
};

export interface GraphFilters {
  nodeTypes: NodeType[];
  verificationStatuses: VerificationStatus[];
  edgeTypes: GraphEdgeType[];
  minConnections: number;
}

export const DEFAULT_GRAPH_FILTERS: GraphFilters = {
  nodeTypes: [...GRAPH_NODE_TYPES],
  verificationStatuses: [...GRAPH_STATUSES],
  edgeTypes: [...GRAPH_EDGE_TYPES],
  minConnections: 0,
};

export interface GraphPosition {
  x: number;
  y: number;
}

export interface GraphNode {
  /** Composite React Flow id, e.g. `claim-cl-1`. */
  id: string;
  nodeType: NodeType;
  entityId: string;
  label: string;
  /**
   * The recorded verification status. `null` means the record carries none
   * (a party), which is never rendered as `unknown`-but-recorded.
   */
  status: VerificationStatus | null;
  statusRecorded: boolean;
  /** Recorded connection count used by the minimum-connections filter. */
  connections: number;
  position: GraphPosition;
}

export interface GraphEdgeDiagnostic {
  /** Raw stored relation, kept as a diagnostic only. */
  rawRelation: string | null;
  note: string;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: GraphEdgeType;
  label: string;
  inferred: boolean;
  animated: boolean;
  color: string;
  dashed: boolean;
  diagnostic: GraphEdgeDiagnostic | null;
}

export interface GraphCaseTotals {
  claims: number;
  evidence: number;
  parties: number;
  /** Recorded claim→evidence passages, before any filter. */
  passages: number;
}

export interface GraphModel {
  nodes: GraphNode[];
  edges: GraphEdge[];
  counts: {
    claims: number;
    evidence: number;
    parties: number;
    nodes: number;
    edges: number;
  };
  caseTotals: GraphCaseTotals;
  /** Displayed edge count per reading; every reading is always present. */
  relations: Record<GraphEdgeType, number>;
  /** Edges whose effective relation is not recorded or not recognised. */
  unresolvedEdges: number;
  filters: GraphFilters;
}

export interface GraphModelInput {
  claims: Claim[];
  evidence: Evidence[];
  parties: Party[];
  filters?: GraphFilters;
}

const COLUMN_X: Record<NodeType, number> = {
  claim: 0,
  party: 300,
  evidence: 600,
};

const ROW_HEIGHT = 150;
const MAX_LABEL_LENGTH = 50;

const truncate = (value: string): string =>
  value.length > MAX_LABEL_LENGTH ? `${value.substring(0, MAX_LABEL_LENGTH)}...` : value;

const positionFor = (nodeType: NodeType, index: number): GraphPosition => ({
  x: COLUMN_X[nodeType] + (index % 2) * 220,
  y: Math.floor(index / 2) * ROW_HEIGHT,
});

/**
 * Exact-match reading of the effective relation.
 *
 * Deliberately not `includes`/`toLowerCase`: an unrecognised or absent value is
 * *unresolved*, never support. `unknown` here means "the record does not resolve
 * this passage", and its diagnostic says which case applies.
 */
const resolveEffectiveEdgeType = (
  effectiveRelation: string | null | undefined
): { type: GraphEdgeType; note: string } => {
  switch (effectiveRelation) {
    case 'supports':
      return {
        type: 'supports',
        note: 'Effective relation is an explicit support assessment. The raw stored value is a diagnostic only.',
      };
    case 'contradicts':
      return {
        type: 'contradicts',
        note: 'Effective relation is an explicit contradiction assessment. The raw stored value is a diagnostic only.',
      };
    case 'reported_by':
      return {
        type: 'reported_by',
        note: 'The source reported this passage. Reporting is not corroboration and the raw stored value is a diagnostic only.',
      };
    case 'uncertain':
      return {
        type: 'uncertain',
        note: 'The recorded assessment is uncertain. It is neither support nor opposition.',
      };
    case null:
    case undefined:
      return {
        type: 'unknown',
        note: 'Effective relation not recorded. This passage is unresolved, never support or opposition.',
      };
    default:
      return {
        type: 'unknown',
        note: `Unrecognised effective relation value. This passage is unresolved, never support or opposition.${
          typeof effectiveRelation === 'string' && effectiveRelation.trim() !== ''
            ? ` Recorded value (diagnostic): ${effectiveRelation}`
            : ''
        }`,
      };
  }
};

const rawRelationOf = (relation: unknown): string | null =>
  typeof relation === 'string' && relation.trim() !== '' ? relation : null;

const EMPTY_RELATIONS = (): Record<GraphEdgeType, number> => ({
  supports: 0,
  contradicts: 0,
  reported_by: 0,
  uncertain: 0,
  unknown: 0,
  inferred_mention: 0,
});

/**
 * Build the filtered graph. An edge is only emitted when both of its endpoints
 * are in the filtered node set, so a filtered view can never contain a dangling
 * edge.
 */
export function buildGraphModel({
  claims,
  evidence,
  parties,
  filters = DEFAULT_GRAPH_FILTERS,
}: GraphModelInput): GraphModel {
  const nodes: GraphNode[] = [];
  const nodeIndexForType: Record<NodeType, number> = { claim: 0, evidence: 0, party: 0 };

  const statusAllowed = (status: VerificationStatus, recorded: boolean): boolean =>
    // A record with no status at all (a party) is not filtered by a status list
    // it never carried.
    !recorded || filters.verificationStatuses.includes(status);

  const minConnections = filters.minConnections > 0 ? filters.minConnections : 0;

  if (filters.nodeTypes.includes('claim')) {
    for (const claim of claims) {
      if (!statusAllowed(claim.verificationStatus, true)) continue;
      const connections = claim.supportCount + claim.opposeCount;
      if (connections < minConnections) continue;
      const index = nodeIndexForType.claim++;
      nodes.push({
        id: `claim-${claim.id}`,
        nodeType: 'claim',
        entityId: claim.id,
        label: truncate(claim.text),
        status: claim.verificationStatus,
        statusRecorded: true,
        connections,
        position: positionFor('claim', index),
      });
    }
  }

  if (filters.nodeTypes.includes('evidence')) {
    for (const item of evidence) {
      if (!statusAllowed(item.verificationStatus, true)) continue;
      const connections = item.linkedClaims.length;
      if (connections < minConnections) continue;
      const index = nodeIndexForType.evidence++;
      nodes.push({
        id: `evidence-${item.id}`,
        nodeType: 'evidence',
        entityId: item.id,
        label: truncate(item.title || item.originUrl || 'Untitled evidence'),
        status: item.verificationStatus,
        statusRecorded: true,
        connections,
        position: positionFor('evidence', index),
      });
    }
  }

  if (filters.nodeTypes.includes('party')) {
    for (const item of parties) {
      const connections = item.associatedClaimsCount;
      if (connections < minConnections) continue;
      const index = nodeIndexForType.party++;
      nodes.push({
        id: `party-${item.id}`,
        nodeType: 'party',
        entityId: item.id,
        label: truncate(item.name),
        status: null,
        statusRecorded: false,
        connections,
        position: positionFor('party', index),
      });
    }
  }

  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges: GraphEdge[] = [];
  const relations = EMPTY_RELATIONS();

  const pushEdge = (
    edge: Omit<GraphEdge, 'label' | 'animated' | 'color' | 'dashed'>
  ): void => {
    if (!filters.edgeTypes.includes(edge.type)) return;
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) return;
    const style = GRAPH_EDGE_STYLES[edge.type];
    edges.push({
      ...edge,
      label: style.label,
      animated: style.animated,
      color: style.color,
      dashed: style.dashed,
    });
    relations[edge.type] += 1;
  };

  for (const claim of claims) {
    const claimId = `claim-${claim.id}`;
    if (!nodeIds.has(claimId)) continue;
    for (const link of claim.evidence) {
      const evidenceId = `evidence-${link.id}`;
      if (!nodeIds.has(evidenceId)) continue;
      const { type, note } = resolveEffectiveEdgeType(link.effectiveRelation);
      pushEdge({
        id: `${claimId}-${evidenceId}`,
        source: claimId,
        target: evidenceId,
        type,
        inferred: false,
        diagnostic: { rawRelation: rawRelationOf(link.relation), note },
      });
    }
  }

  for (const party of parties) {
    const partyId = `party-${party.id}`;
    if (!nodeIds.has(partyId)) continue;
    const needle = party.name.trim().toLowerCase();
    if (needle === '') continue;
    for (const claim of claims) {
      const claimId = `claim-${claim.id}`;
      if (!nodeIds.has(claimId)) continue;
      // Lexical only: this is an inference from the claim text, not a stored
      // relationship, and it proves nothing about independence.
      if (!claim.text.toLowerCase().includes(needle)) continue;
      pushEdge({
        id: `${partyId}-${claimId}`,
        source: partyId,
        target: claimId,
        type: 'inferred_mention',
        inferred: true,
        diagnostic: {
          rawRelation: null,
          note: 'Inferred from a lexical match on the claim text. Not a recorded relationship and not proof of independence.',
        },
      });
    }
  }

  return {
    nodes,
    edges,
    counts: {
      claims: nodes.filter((node) => node.nodeType === 'claim').length,
      evidence: nodes.filter((node) => node.nodeType === 'evidence').length,
      parties: nodes.filter((node) => node.nodeType === 'party').length,
      nodes: nodes.length,
      edges: edges.length,
    },
    caseTotals: {
      claims: claims.length,
      evidence: evidence.length,
      parties: parties.length,
      passages: claims.reduce((total, claim) => total + claim.evidence.length, 0),
    },
    relations,
    unresolvedEdges: relations.unknown,
    filters,
  };
}

/** True when the filters would hide something the case actually contains. */
export function isFilteredGraph(model: GraphModel): boolean {
  const { filters } = model;
  const sameSet = <T,>(values: readonly T[], allowed: readonly T[]): boolean =>
    values.length === allowed.length && allowed.every((value) => values.includes(value));
  return !(
    sameSet(filters.nodeTypes, GRAPH_NODE_TYPES) &&
    sameSet(filters.verificationStatuses, GRAPH_STATUSES) &&
    sameSet(filters.edgeTypes, GRAPH_EDGE_TYPES) &&
    (filters.minConnections || 0) === 0
  );
}

/** Apply operator-moved node positions without changing what the graph means. */
export function applyNodePositions(
  model: GraphModel,
  positions: Record<string, GraphPosition>
): GraphNode[] {
  return model.nodes.map((node) =>
    positions[node.id] ? { ...node, position: positions[node.id] } : node
  );
}

export interface GraphExportMeta {
  caseId: string | null;
  generatedAt: string;
}

export interface GraphExportNode {
  id: string;
  type: NodeType;
  entityId: string;
  label: string;
  status: VerificationStatus | null;
  connections: number;
}

export interface GraphExportEdge {
  id: string;
  source: string;
  target: string;
  relation: GraphEdgeType;
  label: string;
  inferred: boolean;
  diagnostic: GraphEdgeDiagnostic | null;
}

export interface GraphExportDocument {
  format: 'triangulate.corroboration-graph.v1';
  caseId: string | null;
  generatedAt: string;
  scope: {
    filtered: boolean;
    filters: GraphFilters;
    displayed: { nodes: number; edges: number };
    caseTotals: GraphCaseTotals;
    relations: Record<GraphEdgeType, number>;
  };
  nodes: GraphExportNode[];
  edges: GraphExportEdge[];
  caveat: string;
}

export const GRAPH_EXPORT_CAVEAT =
  'This export contains the nodes and edges the reader currently displays, filtered by the recorded filters. Graph shape is not proof of independence, corroboration, or completion.';

/**
 * Serialise exactly what is on screen: only intended graph fields, an explicit
 * filtered scope, and the raw stored relation as a labelled diagnostic. It never
 * dumps an inspector DTO and never adds an edge the canvas does not draw.
 */
export function buildGraphExport(
  model: GraphModel,
  meta: GraphExportMeta
): GraphExportDocument {
  return {
    format: 'triangulate.corroboration-graph.v1',
    caseId: meta.caseId,
    generatedAt: meta.generatedAt,
    scope: {
      filtered: isFilteredGraph(model),
      filters: {
        nodeTypes: [...model.filters.nodeTypes],
        verificationStatuses: [...model.filters.verificationStatuses],
        edgeTypes: [...model.filters.edgeTypes],
        minConnections: model.filters.minConnections || 0,
      },
      displayed: { nodes: model.nodes.length, edges: model.edges.length },
      caseTotals: { ...model.caseTotals },
      relations: { ...model.relations },
    },
    nodes: model.nodes.map((node) => ({
      id: node.id,
      type: node.nodeType,
      entityId: node.entityId,
      label: node.label,
      status: node.status,
      connections: node.connections,
    })),
    edges: model.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      relation: edge.type,
      label: edge.label,
      inferred: edge.inferred,
      diagnostic: edge.diagnostic ? { ...edge.diagnostic } : null,
    })),
    caveat: GRAPH_EXPORT_CAVEAT,
  };
}
