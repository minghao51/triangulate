import { describe, expect, it } from 'vitest';

import type { Claim, ClaimEvidenceLink, Evidence, Party } from '../../types/backend-models';
import {
  DEFAULT_GRAPH_FILTERS,
  buildGraphExport,
  buildGraphModel,
  type GraphFilters,
  type GraphModel,
} from './graph-model';

/**
 * A02 — corroboration graph truth.
 *
 * The graph is a reader over recorded data: the edge reading comes from the
 * API's *effective* relation vocabulary by exact match, the raw stored value
 * survives only as a labelled diagnostic, and lexical party mentions are
 * labelled as inferred. Render and export are the same filtered model.
 */

const link = (overrides: Partial<ClaimEvidenceLink>): ClaimEvidenceLink => ({
  id: 'ev-1',
  relation: 'supports',
  confidenceScore: null,
  sourceDiversityRank: null,
  title: 'Evidence one',
  publisher: 'Publisher',
  originUrl: 'https://example.com/one',
  sourceType: 'rss',
  ...overrides,
});

const claim = (id: string, overrides: Partial<Claim> = {}): Claim => ({
  id,
  text: `Claim ${id} text`,
  verificationStatus: 'confirmed',
  type: 'fact',
  controversyScore: null,
  supportCount: 0,
  opposeCount: 0,
  sourceDiversityCount: 0,
  claimSignature: id,
  narrativeClusterId: null,
  evidence: [],
  ...overrides,
});

const evidence = (id: string, overrides: Partial<Evidence> = {}): Evidence => ({
  id,
  title: `Evidence ${id}`,
  originUrl: `https://example.com/${id}`,
  canonicalUrl: `https://example.com/${id}`,
  publisher: 'Publisher',
  sourceType: 'rss',
  verificationStatus: 'confirmed',
  credibilityTier: 'high',
  requiresHumanReview: false,
  currentCaptureId: null,
  linkedClaims: [],
  verificationChecks: [],
  ...overrides,
});

const party = (id: string, name: string, overrides: Partial<Party> = {}): Party => ({
  id,
  name,
  aliases: [],
  description: 'Recorded party',
  overallStance: 'neutral',
  isModelInferred: false,
  associatedClaimsCount: 1,
  investigationData: null,
  claimsSupported: 1,
  claimsContested: 0,
  ...overrides,
});

const withFilters = (overrides: Partial<GraphFilters>): GraphFilters => ({
  ...DEFAULT_GRAPH_FILTERS,
  ...overrides,
});

const edgeFor = (model: GraphModel, evidenceId: string) =>
  model.edges.find((edge) => edge.target === `evidence-${evidenceId}`);

describe('A02 effective relation mapping', () => {
  // Raw stored value deliberately conflicts with (or contradicts) the effective
  // reading in every row, so a substring/raw-text mapping fails visibly.
  const conflictClaim = claim('cl-conflict', {
    text: 'Claim text that names no party',
    evidence: [
      link({ id: 'ev-support', relation: 'opposes', effectiveRelation: 'supports' }),
      link({ id: 'ev-contradict', relation: 'supports', effectiveRelation: 'contradicts' }),
      link({ id: 'ev-reported', relation: 'supports', effectiveRelation: 'reported_by' }),
      link({ id: 'ev-uncertain', relation: 'supports', effectiveRelation: 'uncertain' }),
      // Effective relation not recorded at all: legacy payload.
      link({ id: 'ev-missing', relation: 'supports', effectiveRelation: undefined }),
      // Present but outside the vocabulary: exact match only.
      link({ id: 'ev-unrecognised', relation: 'supports', effectiveRelation: 'Supports' as never }),
    ],
  });
  const conflictEvidence = [
    evidence('ev-support'),
    evidence('ev-contradict'),
    evidence('ev-reported'),
    evidence('ev-uncertain'),
    evidence('ev-missing'),
    evidence('ev-unrecognised'),
  ];

  const model = () =>
    buildGraphModel({
      claims: [conflictClaim],
      evidence: conflictEvidence,
      parties: [],
      filters: DEFAULT_GRAPH_FILTERS,
    });

  it('reads the effective vocabulary exactly and never the raw stored text', () => {
    const current = model();

    expect(edgeFor(current, 'ev-support')?.type).toBe('supports');
    expect(edgeFor(current, 'ev-contradict')?.type).toBe('contradicts');
    expect(edgeFor(current, 'ev-reported')?.type).toBe('reported_by');
    expect(edgeFor(current, 'ev-uncertain')?.type).toBe('uncertain');
    expect(edgeFor(current, 'ev-missing')?.type).toBe('unknown');
    expect(edgeFor(current, 'ev-unrecognised')?.type).toBe('unknown');

    // Every edge keeps the raw stored value, labelled as a diagnostic only.
    expect(edgeFor(current, 'ev-reported')?.diagnostic?.rawRelation).toBe('supports');
    expect(edgeFor(current, 'ev-support')?.diagnostic?.rawRelation).toBe('opposes');
    expect(edgeFor(current, 'ev-missing')?.diagnostic?.note).toMatch(/not recorded/i);
    expect(edgeFor(current, 'ev-unrecognised')?.diagnostic?.note).toMatch(/unrecognised/i);
    expect(current.unresolvedEdges).toBe(2);
  });

  it('animates only support and never labels another reading as support', () => {
    const current = model();

    const supports = edgeFor(current, 'ev-support')!;
    const contradicts = edgeFor(current, 'ev-contradict')!;
    const reported = edgeFor(current, 'ev-reported')!;
    const uncertain = edgeFor(current, 'ev-uncertain')!;
    const missing = edgeFor(current, 'ev-missing')!;

    // Only an explicit support assessment animates.
    expect(supports.animated).toBe(true);
    expect([contradicts, reported, uncertain, missing].every((edge) => !edge.animated)).toBe(true);

    expect(missing.dashed).toBe(true);
    expect(reported.dashed).toBe(false);

    // A non-support reading is never labelled as support.
    for (const edge of [contradicts, reported, uncertain, missing]) {
      expect(edge.label.toLowerCase()).not.toMatch(/^supports?$/);
    }
  });

  it('labels lexical party mentions as inferred instead of a recorded relationship', () => {
    const mentions = buildGraphModel({
      claims: [claim('cl-party', { text: 'Gate Authority signed the water concession.' })],
      evidence: [],
      parties: [party('pa-1', 'Gate Authority')],
      filters: DEFAULT_GRAPH_FILTERS,
    });

    const edge = mentions.edges.find((candidate) => candidate.type === 'inferred_mention');
    expect(edge).toBeDefined();
    expect(edge?.inferred).toBe(true);
    expect(edge?.label).toMatch(/inferred/i);
    expect(edge?.dashed).toBe(true);
    expect(edge?.diagnostic?.note).toMatch(/not a recorded relationship/i);
  });

  it('filters relationships by effective type, not by the raw stored value', () => {
    const supportsOnly = buildGraphModel({
      claims: [conflictClaim],
      evidence: conflictEvidence,
      parties: [],
      filters: withFilters({ edgeTypes: ['supports'] }),
    });

    expect(supportsOnly.edges.map((edge) => edge.type)).toEqual(['supports']);
    expect(supportsOnly.edges[0].target).toBe('evidence-ev-support');
  });
});

describe('A02 filtered render/export parity', () => {
  const graphClaims = [
    claim('cl-1', {
      evidence: [
        link({ id: 'ev-1', relation: 'supports', effectiveRelation: 'supports' }),
        link({ id: 'ev-2', relation: 'supports', effectiveRelation: 'reported_by' }),
      ],
    }),
    claim('cl-2', {
      verificationStatus: 'contested',
      evidence: [link({ id: 'ev-2', relation: 'opposes', effectiveRelation: 'contradicts' })],
    }),
  ];
  const graphEvidence = [evidence('ev-1'), evidence('ev-2', { verificationStatus: 'probable' })];
  const graphParties = [party('pa-1', 'Gate Authority')];

  const build = (filters: GraphFilters = DEFAULT_GRAPH_FILTERS) =>
    buildGraphModel({
      claims: graphClaims,
      evidence: graphEvidence,
      parties: graphParties,
      filters,
    });

  it('never emits an edge whose endpoint was filtered out', () => {
    const variants: GraphFilters[] = [
      DEFAULT_GRAPH_FILTERS,
      withFilters({ nodeTypes: ['claim'] }),
      withFilters({ nodeTypes: ['evidence'] }),
      withFilters({ nodeTypes: ['party', 'evidence'] }),
      withFilters({ verificationStatuses: ['contested'] }),
      withFilters({ verificationStatuses: [] }),
      withFilters({ minConnections: 2 }),
      withFilters({ edgeTypes: ['reported_by'] }),
      withFilters({ nodeTypes: [], verificationStatuses: [] }),
    ];

    for (const filters of variants) {
      const current = build(filters);
      const nodeIds = new Set(current.nodes.map((node) => node.id));
      for (const edge of current.edges) {
        expect(nodeIds.has(edge.source), `${edge.id} source is filtered out`).toBe(true);
        expect(nodeIds.has(edge.target), `${edge.id} target is filtered out`).toBe(true);
      }
      expect(current.counts.nodes).toBe(current.nodes.length);
      expect(current.counts.edges).toBe(current.edges.length);
    }
  });

  it('exports exactly the filtered nodes and edges, and nothing else', () => {
    const filtered = build(
      withFilters({ nodeTypes: ['claim', 'evidence'], edgeTypes: ['supports'] })
    );
    const exported = buildGraphExport(filtered, {
      caseId: 'case-1',
      generatedAt: '2026-12-04T10:00:00Z',
    });

    expect(exported.scope.filtered).toBe(true);
    expect(exported.nodes.map((node) => node.id)).toEqual([
      'claim-cl-1',
      'claim-cl-2',
      'evidence-ev-1',
      'evidence-ev-2',
    ]);
    expect(exported.edges.map((edge) => edge.id)).toEqual(['claim-cl-1-evidence-ev-1']);
    expect(exported.edges[0]).toMatchObject({ relation: 'supports', inferred: false });

    // A filtered nodes/edges view is never a dump of the inspector DTO: foreign
    // source-record fields must not leak into the export.
    const forbiddenKeys = [
      'linkedClaims',
      'verificationChecks',
      'currentCaptureId',
      'requiresHumanReview',
      'credibilityTier',
      'evidence',
      'claims',
      'parties',
      'description',
      'aliases',
      'investigationData',
      'originUrl',
      'canonicalUrl',
      'publisher',
      'sourceType',
    ];
    for (const record of [exported.nodes[0], exported.edges[0], exported]) {
      for (const key of forbiddenKeys) {
        expect(record).not.toHaveProperty(key);
      }
    }
    // The raw stored relation is only ever nested under the labelled diagnostic.
    expect(exported.edges[0]).not.toHaveProperty('rawRelation');
    expect(exported).not.toHaveProperty('filters');
  });

  it('reports the filtered scope instead of the whole case', () => {
    const full = build();
    const filtered = build(withFilters({ nodeTypes: ['claim'] }));

    const exportedFull = buildGraphExport(full, { caseId: 'case-1', generatedAt: 'now' });
    const exportedFiltered = buildGraphExport(filtered, { caseId: 'case-1', generatedAt: 'now' });

    expect(exportedFull.scope).toMatchObject({ filtered: false });
    expect(exportedFull.scope.displayed).toMatchObject({ nodes: full.nodes.length, edges: full.edges.length });
    expect(exportedFiltered.scope.displayed).toMatchObject({
      nodes: filtered.nodes.length,
      edges: filtered.edges.length,
    });
    // The case-level totals stay available, but never as the displayed scope.
    expect(exportedFiltered.scope.caseTotals).toEqual(exportedFull.scope.caseTotals);
    expect(exportedFiltered.nodes.every((node) => node.type === 'claim')).toBe(true);
  });

  it('keeps a recorded status and reports an unrecorded one as unavailable', () => {
    const current = build();
    const contested = current.nodes.find((node) => node.id === 'claim-cl-2');
    const partyNode = current.nodes.find((node) => node.id === 'party-pa-1');

    expect(contested?.status).toBe('contested');
    expect(contested?.statusRecorded).toBe(true);
    // A party record carries no verification status: unrecorded, never "unknown
    // but recorded".
    expect(partyNode?.status).toBeNull();
    expect(partyNode?.statusRecorded).toBe(false);
  });
});
