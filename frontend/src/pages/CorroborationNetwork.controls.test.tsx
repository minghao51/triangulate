import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import { CorroborationNetwork } from './CorroborationNetwork';
import type { Claim, ClaimEvidenceLink, Evidence, Party } from '../types/backend-models';
import type { GraphModel } from '../components/data-visualization/graph-model';

/**
 * A02 — corroboration graph controls.
 *
 * The canvas is stubbed (React Flow needs a real layout engine) but it receives
 * the *same* filtered model the export serialises, so a parity assertion here is
 * a real assertion about one source of truth rather than about two renderers.
 */

const apiMocks = vi.hoisted(() => ({
  getClaimsForCase: vi.fn(),
  getEvidenceForCase: vi.fn(),
  getPartiesForCase: vi.fn(),
}));

vi.mock('../services/api', () => apiMocks);

vi.mock('../components/data-visualization/NetworkGraph', () => ({
  NetworkGraph: ({
    model,
    selectedNodeId,
    onNodeClick,
  }: {
    model: GraphModel;
    selectedNodeId: string | null;
    onNodeClick?: (nodeId: string, nodeType: 'claim' | 'evidence' | 'party') => void;
  }) => (
    <div data-testid="graph-canvas-stub" data-node-count={model.nodes.length} data-edge-count={model.edges.length}>
      {model.nodes.map((node) => (
        <button
          key={node.id}
          aria-pressed={node.id === selectedNodeId}
          onClick={() => onNodeClick?.(node.entityId, node.nodeType)}
        >
          {`canvas node ${node.nodeType} ${node.entityId}`}
        </button>
      ))}
    </div>
  ),
}));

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
  text: `Recorded claim ${id}`,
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
  title: `Recorded evidence ${id}`,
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

const party = (id: string, name: string): Party => ({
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
});

const scenario = () => ({
  claims: [
    claim('cl-reported', {
      text: 'Gate Authority reported the concession date without an assessment.',
      controversyScore: null,
      evidence: [link({ id: 'ev-1', relation: 'supports', effectiveRelation: 'reported_by' })],
    }),
    claim('cl-contested', {
      verificationStatus: 'contested',
      evidence: [link({ id: 'ev-2', relation: 'supports', effectiveRelation: 'contradicts' })],
    }),
  ],
  evidence: [evidence('ev-1'), evidence('ev-2', { verificationStatus: 'probable' })],
  parties: [party('pa-1', 'Gate Authority')],
});

function renderNetwork() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/cases/case-1/network']}>
        <Routes>
          <Route path="/cases/:id/network" element={<CorroborationNetwork />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const loadedScenario = () => {
  const data = scenario();
  apiMocks.getClaimsForCase.mockResolvedValue(data.claims);
  apiMocks.getEvidenceForCase.mockResolvedValue(data.evidence);
  apiMocks.getPartiesForCase.mockResolvedValue(data.parties);
  return data;
};

const readBlob = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

const capturedBlobs: Blob[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  capturedBlobs.length = 0;
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: (blob: Blob) => {
      capturedBlobs.push(blob);
      return `blob:mock/${capturedBlobs.length}`;
    },
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const exportGraph = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Export data (JSON)' }));
  await waitFor(() => expect(capturedBlobs.length).toBeGreaterThan(0));
  return JSON.parse(await readBlob(capturedBlobs[capturedBlobs.length - 1])) as {
    nodes: { id: string; type: string }[];
    edges: { id: string; relation: string }[];
    scope: { filtered: boolean; displayed: { nodes: number; edges: number } };
  };
};

describe('A02 corroboration graph controls', () => {
  it('does not ship the inert image-export control', async () => {
    loadedScenario();
    renderNetwork();
    await screen.findByTestId('graph-canvas-stub');

    expect(screen.queryByRole('button', { name: /export image/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export data (JSON)' })).toBeDefined();
  });

  it('shows a missing controversy score as unavailable, not zero', async () => {
    loadedScenario();
    renderNetwork();

    fireEvent.click(await screen.findByRole('button', { name: 'Select claim cl-reported' }));

    const inspector = await screen.findByTestId('network-inspector');
    expect(within(inspector).getByText('Controversy')).toBeDefined();
    expect(within(inspector).getByText('Unavailable')).toBeDefined();
    expect(within(inspector).queryByText('0.00')).toBeNull();
  });

  it('badges the selected node with its recorded status', async () => {
    loadedScenario();
    renderNetwork();

    fireEvent.click(await screen.findByRole('button', { name: 'Select claim cl-contested' }));
    const inspector = await screen.findByTestId('network-inspector');
    expect(within(inspector).getByText('contested')).toBeDefined();
  });

  it('renders and exports the same filtered nodes and edges', async () => {
    loadedScenario();
    renderNetwork();
    await screen.findByTestId('graph-canvas-stub');

    const full = await exportGraph();
    expect(full.scope.filtered).toBe(false);
    expect(full.nodes.map((node) => node.id).sort()).toEqual([
      'claim-cl-contested',
      'claim-cl-reported',
      'evidence-ev-1',
      'evidence-ev-2',
      'party-pa-1',
    ]);
    expect(full.edges.map((edge) => edge.relation).sort()).toEqual([
      'contradicts',
      'inferred_mention',
      'reported_by',
    ]);

    // Toggle Evidence off: the canvas model and the export lose it together.
    // The inferred party mention survives, because neither endpoint went away.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Evidence' }));

    await waitFor(() =>
      expect(screen.getByTestId('graph-canvas-stub').getAttribute('data-edge-count')).toBe('1')
    );
    expect(screen.getByTestId('graph-canvas-stub').getAttribute('data-node-count')).toBe('3');

    const filtered = await exportGraph();
    expect(filtered.scope.filtered).toBe(true);
    expect(filtered.nodes.every((node) => node.type !== 'evidence')).toBe(true);
    expect(filtered.edges.map((edge) => edge.relation)).toEqual(['inferred_mention']);
    expect(filtered.nodes.length).toBe(3);

    // Restore: the recorded evidence returns with its incident edges.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Evidence' }));
    await waitFor(() =>
      expect(screen.getByTestId('graph-canvas-stub').getAttribute('data-edge-count')).toBe('3')
    );
  });

  it('clears the inspector when the selected node is filtered out', async () => {
    loadedScenario();
    renderNetwork();

    fireEvent.click(await screen.findByRole('button', { name: 'Select claim cl-reported' }));
    expect(await screen.findByTestId('network-inspector')).toBeDefined();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Claim' }));

    await waitFor(() => expect(screen.queryByTestId('network-inspector')).toBeNull());
    expect(screen.getByText('Select a node to view details')).toBeDefined();
  });

  it('clears the inspector when a poll removes the selected entity', async () => {
    loadedScenario();
    renderNetwork();

    fireEvent.click(await screen.findByRole('button', { name: 'Select claim cl-reported' }));
    expect(await screen.findByTestId('network-inspector')).toBeDefined();

    // A later read no longer contains cl-reported.
    apiMocks.getClaimsForCase.mockResolvedValue([claim('cl-contested')]);
    apiMocks.getEvidenceForCase.mockResolvedValue([]);
    apiMocks.getPartiesForCase.mockResolvedValue([]);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh network data' }));

    await waitFor(() => expect(screen.queryByTestId('network-inspector')).toBeNull());
    expect(screen.getByText('Select a node to view details')).toBeDefined();
  });

  it('distinguishes a filter that matches nothing from an empty case', async () => {
    loadedScenario();
    renderNetwork();
    await screen.findByTestId('graph-canvas-stub');

    // Exclude every recorded status, then the status-less party nodes.
    for (const status of ['Confirmed', 'Contested', 'Probable']) {
      fireEvent.click(screen.getByRole('checkbox', { name: status }));
    }
    fireEvent.click(screen.getByRole('checkbox', { name: 'Party' }));

    const noMatch = await screen.findByTestId('network-no-match');
    expect(noMatch.textContent).toMatch(/no nodes match the current filters/i);
    // The recorded case is not empty, so the empty-case copy must not appear.
    expect(screen.queryByText(/have been recorded for this case/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeDefined();

    const empty = await exportGraph();
    expect(empty.nodes).toEqual([]);
    expect(empty.edges).toEqual([]);
  });

  it('lists every relationship with its effective reading and the raw stored value as a diagnostic', async () => {
    loadedScenario();
    renderNetwork();

    const list = await screen.findByTestId('network-relationship-list');
    const reported = list.querySelector('[data-relation="reported_by"]') as HTMLElement;
    expect(reported.textContent).toMatch(/reported by/i);
    expect(reported.textContent).toMatch(/raw stored value \(diagnostic\): supports/i);

    const inferred = list.querySelector('[data-relation="inferred_mention"]') as HTMLElement;
    expect(inferred.textContent).toMatch(/inferred/i);
    expect(inferred.textContent).toMatch(/not a recorded relationship/i);
  });

  it('keeps the legend, reading rule and keyboard-reachable node selection', async () => {
    loadedScenario();
    renderNetwork();
    await screen.findByTestId('graph-canvas-stub');

    const legend = screen.getByTestId('network-legend');
    for (const relation of ['Supports', 'Contradicts', 'Reported by', 'Uncertain', 'Inferred mention']) {
      expect(within(legend).getByText(relation)).toBeDefined();
    }
    expect(screen.getByRole('note').textContent).toMatch(/not independent proof/i);

    const rail = screen.getByTestId('network-node-list');
    const buttons = within(rail).getAllByRole('button');
    expect(buttons.length).toBe(5);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: 'Select claim cl-contested' }));
    expect(screen.getByRole('button', { name: 'Select claim cl-contested' }).getAttribute('aria-pressed')).toBe('true');
    expect(await screen.findByTestId('network-inspector')).toBeDefined();
  });

  it('keeps case links and a refresh control', async () => {
    loadedScenario();
    renderNetwork();

    await screen.findByTestId('graph-canvas-stub');
    expect(screen.getByRole('link', { name: /back to case overview/i }).getAttribute('href')).toBe('/cases/case-1');
    expect(screen.getByRole('link', { name: /open the claims view/i }).getAttribute('href')).toBe('/cases/case-1/claims');
    expect(screen.getByRole('button', { name: 'Refresh network data' })).toBeDefined();
  });
});
