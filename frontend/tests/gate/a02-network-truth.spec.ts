import { test, expect } from '@playwright/test';
import { CASE_ID, assertNoForeignNetwork, installApiMock } from './support/mock-api';
import {
  assertNoHorizontalOverflow,
  attachPageHygiene,
} from './support/page-hygiene';

/**
 * A02 — corroboration graph truth and controls.
 *
 * Isolated Chromium journey over the *real* graph component: every `/api/**`
 * request is answered by the synthetic gate API, so nothing reaches a backend.
 * Raw stored relations deliberately conflict with the effective relation on
 * every fixture, and one link carries no effective relation at all.
 *
 * The journey proves, in a browser:
 *  1. an edge is read from the effective relation, never from raw text;
 *  2. the legend/labels never present reported-only or unresolved as support;
 *  3. a node-type filter removes the node *and* its incident edges from both
 *     the canvas and the JSON export;
 *  4. a filter change clears a stale inspector, and replaced query data updates
 *     the visible graph;
 *  5. the canvas is usable at 375px with graph/selected evidence before filters.
 */

const CLAIMS = [
  {
    id: 'cl-net-support',
    // Names the party, so the lexical mention is exercised too.
    text: 'Gate Authority support claim: the water concession was signed in March.',
    verificationStatus: 'confirmed',
    type: 'fact',
    controversyScore: null,
    supportCount: 1,
    opposeCount: 0,
    sourceDiversityCount: 1,
    claimSignature: 'sig-net-support',
    narrativeClusterId: null,
    verificationProvenance: 'unknown',
    evidence: [
      {
        id: 'ev-net-support',
        // Raw text says the opposite of the effective reading.
        relation: 'opposes',
        effectiveRelation: 'supports',
        confidenceScore: null,
        sourceDiversityRank: null,
        title: 'Gate network evidence support',
        publisher: 'Gate Publisher',
        originUrl: 'https://example.com/net-support',
        sourceType: 'rss',
        alignmentStatus: 'exact',
        diagnosticReason: null,
      },
    ],
  },
  {
    id: 'cl-net-contradicts',
    text: 'Gate contradiction claim: the record disputes the March signature.',
    verificationStatus: 'contested',
    type: 'allegation',
    controversyScore: null,
    supportCount: 0,
    opposeCount: 1,
    sourceDiversityCount: 1,
    claimSignature: 'sig-net-contradicts',
    narrativeClusterId: null,
    verificationProvenance: 'unknown',
    evidence: [
      {
        id: 'ev-net-contradicts',
        relation: 'supports',
        effectiveRelation: 'contradicts',
        confidenceScore: null,
        sourceDiversityRank: null,
        title: 'Gate network evidence contradicts',
        publisher: 'Second Gate Publisher',
        originUrl: 'https://example.com/net-contradicts',
        sourceType: 'html',
        alignmentStatus: 'exact',
        diagnosticReason: null,
      },
    ],
  },
  {
    id: 'cl-net-reported',
    text: 'Gate reported-only claim: a source reported the date without assessment.',
    verificationStatus: 'confirmed',
    type: 'fact',
    controversyScore: null,
    supportCount: 0,
    opposeCount: 0,
    sourceDiversityCount: 1,
    claimSignature: 'sig-net-reported',
    narrativeClusterId: null,
    verificationProvenance: 'unknown',
    evidence: [
      {
        id: 'ev-net-reported',
        relation: 'supports',
        effectiveRelation: 'reported_by',
        confidenceScore: null,
        sourceDiversityRank: null,
        title: 'Gate network evidence reported',
        publisher: 'Gate Publisher',
        originUrl: 'https://example.com/net-reported',
        sourceType: 'rss',
        alignmentStatus: 'exact',
        diagnosticReason: null,
      },
    ],
  },
  {
    id: 'cl-net-uncertain',
    text: 'Gate uncertain claim: an unvalidated passage is recorded.',
    verificationStatus: 'unknown',
    type: 'allegation',
    controversyScore: null,
    supportCount: 0,
    opposeCount: 0,
    sourceDiversityCount: 0,
    claimSignature: 'sig-net-uncertain',
    narrativeClusterId: null,
    verificationProvenance: 'legacy_unknown',
    evidence: [
      {
        id: 'ev-net-uncertain',
        relation: 'supports',
        effectiveRelation: 'uncertain',
        confidenceScore: null,
        sourceDiversityRank: null,
        title: 'Gate network evidence uncertain',
        publisher: 'Third Gate Publisher',
        originUrl: 'https://example.com/net-uncertain',
        sourceType: 'rss',
        alignmentStatus: 'not_provided',
        diagnosticReason: null,
      },
    ],
  },
  {
    id: 'cl-net-missing',
    text: 'Gate legacy claim: the link records no effective relation.',
    verificationStatus: 'confirmed',
    type: 'fact',
    controversyScore: null,
    supportCount: 0,
    opposeCount: 0,
    sourceDiversityCount: 1,
    claimSignature: 'sig-net-missing',
    narrativeClusterId: null,
    verificationProvenance: 'legacy_unknown',
    evidence: [
      {
        id: 'ev-net-missing',
        // No `effectiveRelation` at all: legacy payload, never support.
        relation: 'supports',
        confidenceScore: null,
        sourceDiversityRank: null,
        title: 'Gate network evidence legacy',
        publisher: 'Gate Publisher',
        originUrl: 'https://example.com/net-missing',
        sourceType: 'rss',
        alignmentStatus: 'not_provided',
        diagnosticReason: null,
      },
    ],
  },
];

const EVIDENCE = [
  ['ev-net-support', 'Gate network evidence support', 'confirmed'],
  ['ev-net-contradicts', 'Gate network evidence contradicts', 'probable'],
  ['ev-net-reported', 'Gate network evidence reported', 'confirmed'],
  ['ev-net-uncertain', 'Gate network evidence uncertain', 'unknown'],
  ['ev-net-missing', 'Gate network evidence legacy', 'confirmed'],
].map(([id, title, verificationStatus]) => ({
  id,
  title,
  originUrl: `https://example.com/${id}`,
  canonicalUrl: `https://example.com/${id}`,
  publisher: 'Gate Publisher',
  sourceType: 'rss',
  verificationStatus,
  credibilityTier: 'high',
  requiresHumanReview: false,
  currentCaptureId: null,
  linkedClaims: CLAIMS.filter((claim) => claim.evidence.some((linkItem) => linkItem.id === id)).map(
    (claim) => claim.id
  ),
  verificationChecks: [],
}));

const PARTIES = [
  {
    id: 'pa-net-1',
    name: 'Gate Authority',
    aliases: [],
    description: 'Recorded party for the gate case.',
    overallStance: 'neutral',
    isModelInferred: false,
    associatedClaimsCount: 1,
    investigationData: null,
    claimsSupported: 1,
    claimsContested: 0,
  },
];

const nodeCount = (page: import('@playwright/test').Page) => page.locator('.react-flow__node').count();
const edgeCount = (page: import('@playwright/test').Page) => page.locator('.react-flow__edge').count();

const readExport = async (page: import('@playwright/test').Page) => {
  await page.waitForFunction(
    () => ((window as unknown as { __networkExports?: string[] }).__networkExports ?? []).length > 0
  );
  const raw = await page.evaluate(() => {
    const values = (window as unknown as { __networkExports?: string[] }).__networkExports ?? [];
    return values[values.length - 1];
  });
  return JSON.parse(raw) as {
    nodes: { id: string; type: string }[];
    edges: { id: string; source: string; target: string; relation: string; diagnostic: unknown }[];
    scope: { filtered: boolean; displayed: { nodes: number; edges: number } };
  };
};

const exportGraph = async (page: import('@playwright/test').Page) => {
  await page.evaluate(() => {
    (window as unknown as { __networkExports?: string[] }).__networkExports = [];
  });
  await page.getByRole('button', { name: 'Export data (JSON)' }).click();
  return readExport(page);
};

interface NetworkOverrides {
  claimsOverview: { body: unknown };
  evidence: { body: unknown };
  parties: { body: unknown };
}

const networkOverrides = (): NetworkOverrides => ({
  claimsOverview: { body: { claims: CLAIMS, narratives: [] } },
  evidence: { body: EVIDENCE },
  parties: { body: PARTIES },
});

const gotoNetwork = async (page: import('@playwright/test').Page) => {
  await page.goto(`/cases/${CASE_ID}/network`);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Corroboration Network' })
  ).toBeVisible();
};

/** Capture the exported JSON from the blob URL the app generates. */
const installExportCapture = async (page: import('@playwright/test').Page) => {
  await page.addInitScript(() => {
    const target = window as unknown as { __networkExports: string[] };
    target.__networkExports = [];
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      void blob
        .text()
        .then((text) => target.__networkExports.push(text))
        .catch(() => undefined);
      return original(blob);
    };
  });
};

test.describe('A02 corroboration graph truth', () => {
  test('effective relation semantics and labels', async ({ page }, testInfo) => {
    const hygiene = attachPageHygiene(page);
    const session = await installApiMock(page, { overrides: networkOverrides() });
    await gotoNetwork(page);

    // --- Presentation: a measurable canvas, not a heading-only gate ---------
    const canvas = page.getByTestId('network-canvas');
    await expect(canvas).toBeVisible();
    const canvasBox = await canvas.boundingBox();
    const viewport = page.viewportSize()!;
    expect(canvasBox, 'canvas has a measurable box').not.toBeNull();
    expect(canvasBox!.height).toBeGreaterThan(240);
    expect(canvasBox!.width).toBeGreaterThan(viewport.width < 500 ? 280 : 480);

    // Nothing can be authored on the canvas: the node anchors are inert, so no
    // locally drawn edge can ever reach the export.
    expect(await page.locator('.react-flow__handle.connectable').count()).toBe(0);

    // 11 recorded nodes: 5 claims, 5 evidence, 1 party; 5 passages + 1 mention.
    await expect.poll(() => nodeCount(page)).toBe(11);
    await expect.poll(() => edgeCount(page)).toBe(6);

    // --- Semantics: the effective relation decides the reading ---------------
    await expect(page.locator('.react-flow__edge.network-edge--supports')).toHaveCount(1);
    await expect(page.locator('.react-flow__edge.network-edge--contradicts')).toHaveCount(1);
    await expect(page.locator('.react-flow__edge.network-edge--reported_by')).toHaveCount(1);
    await expect(page.locator('.react-flow__edge.network-edge--uncertain')).toHaveCount(1);
    await expect(page.locator('.react-flow__edge.network-edge--unknown')).toHaveCount(1);
    await expect(page.locator('.react-flow__edge.network-edge--inferred_mention')).toHaveCount(1);

    // Only the explicit support assessment animates.
    await expect(page.locator('.react-flow__edge.network-edge--supports.animated')).toHaveCount(1);
    await expect(page.locator('.react-flow__edge.network-edge--reported_by.animated')).toHaveCount(0);
    await expect(page.locator('.react-flow__edge.network-edge--unknown.animated')).toHaveCount(0);

    // Reported-only is not painted as support.
    const supportStroke = await page
      .locator('.react-flow__edge.network-edge--supports .react-flow__edge-path')
      .first()
      .evaluate((element) => getComputedStyle(element).stroke);
    const reportedStroke = await page
      .locator('.react-flow__edge.network-edge--reported_by .react-flow__edge-path')
      .first()
      .evaluate((element) => getComputedStyle(element).stroke);
    const unresolvedStroke = await page
      .locator('.react-flow__edge.network-edge--unknown .react-flow__edge-path')
      .first()
      .evaluate((element) => getComputedStyle(element).stroke);
    expect(reportedStroke).not.toBe(supportStroke);
    expect(unresolvedStroke).not.toBe(supportStroke);

    // Labels carry the effective reading, never the raw stored text.
    await expect(page.locator('.react-flow__edge.network-edge--reported_by')).toContainText('Reported by');
    await expect(page.locator('.react-flow__edge.network-edge--unknown')).toContainText('Unknown relation');
    await expect(page.locator('.react-flow__edge.network-edge--supports')).toContainText('Supports');

    // The relationship list shows the raw value as a diagnostic only.
    const relationships = page.getByTestId('network-relationship-list');
    await expect(relationships.locator('[data-relation="reported_by"]')).toContainText(
      /raw stored value \(diagnostic\): supports/i
    );
    await expect(relationships.locator('[data-relation="inferred_mention"]')).toContainText(
      /not a recorded relationship/i
    );

    // Legend and reading rule stay visible.
    const legend = page.getByTestId('network-legend');
    await expect(legend.getByText('Reported by')).toBeVisible();
    await expect(legend.getByText('Uncertain')).toBeVisible();
    await expect(legend.getByText('Inferred mention')).toBeVisible();
    await expect(page.getByRole('note').first()).toContainText(/not independent proof/i);

    // Attribution and case links survive.
    await expect(page.locator('.react-flow__attribution')).toBeVisible();
    await expect(page.getByRole('link', { name: /back to case overview/i })).toHaveAttribute(
      'href',
      `/cases/${CASE_ID}`
    );

    hygiene.assertClean(`a02-network-semantics-${testInfo.project.name}`);
    assertNoForeignNetwork(session, 'a02-network-semantics');
    expect(session.audit.every((entry) => entry.method === 'GET')).toBe(true);
  });

  test('filtered canvas and JSON export stay in parity', async ({ page }, testInfo) => {
    const hygiene = attachPageHygiene(page);
    const session = await installApiMock(page, { overrides: networkOverrides() });
    await installExportCapture(page);
    await gotoNetwork(page);
    await expect.poll(() => nodeCount(page)).toBe(11);
    await expect.poll(() => edgeCount(page)).toBe(6);

    // --- Export: the whole filtered model, and only intended fields --------
    const full = await exportGraph(page);
    expect(full.scope.filtered).toBe(false);
    expect(full.nodes).toHaveLength(11);
    expect(full.edges).toHaveLength(6);
    expect(full.edges.map((edge) => edge.relation).sort()).toEqual([
      'contradicts',
      'inferred_mention',
      'reported_by',
      'supports',
      'uncertain',
      'unknown',
    ]);
    const reportedEdge = full.edges.find((edge) => edge.relation === 'reported_by')!;
    expect(reportedEdge.diagnostic).toMatchObject({ rawRelation: 'supports' });

    // --- Selection, then filter: node, incident edges and inspector go ------
    await page.getByRole('button', { name: 'Select claim cl-net-reported' }).click();
    const inspector = page.getByTestId('network-inspector');
    await expect(inspector).toBeVisible();
    await expect(inspector).toContainText('Gate reported-only claim');

    await page.getByRole('checkbox', { name: 'Evidence', exact: true }).click();

    await expect.poll(() => page.locator('.react-flow__node[data-id^="evidence-"]').count()).toBe(0);
    await expect.poll(() => edgeCount(page)).toBe(1); // only the inferred mention remains
    // No rendered edge may still reference the removed evidence nodes.
    await expect(page.locator('.react-flow__edge[data-id*="evidence-"]')).toHaveCount(0);

    const filtered = await exportGraph(page);
    expect(filtered.scope.filtered).toBe(true);
    expect(filtered.nodes.filter((node) => node.type === 'evidence')).toHaveLength(0);
    expect(filtered.edges).toHaveLength(1);
    expect(filtered.edges[0].relation).toBe('inferred_mention');
    // Every exported edge still resolves to two exported nodes: no dangling edge
    // survives the filter in the export either.
    const exportedNodeIds = new Set(filtered.nodes.map((node) => node.id));
    for (const edge of filtered.edges) {
      expect(exportedNodeIds.has(edge.source)).toBe(true);
      expect(exportedNodeIds.has(edge.target)).toBe(true);
    }
    expect(filtered.scope.displayed).toMatchObject({
      nodes: filtered.nodes.length,
      edges: filtered.edges.length,
    });

    // Restore: the evidence returns with its incident passage edges.
    await page.getByRole('checkbox', { name: 'Evidence', exact: true }).click();
    await expect.poll(() => edgeCount(page)).toBe(6);

    // An explicit refresh of the same reads keeps the restored graph intact.
    await page.getByRole('button', { name: 'Refresh network data' }).click();
    await expect.poll(() => edgeCount(page)).toBe(6);

    // --- A filter that hides the selected node clears the stale inspector ---
    await page.getByRole('button', { name: 'Select claim cl-net-reported' }).click();
    await expect(page.getByTestId('network-inspector')).toBeVisible();
    await page.getByRole('checkbox', { name: 'Claim', exact: true }).click();
    await expect(page.getByTestId('network-inspector')).toHaveCount(0);
    await expect(page.getByText('Select a node to view details')).toBeVisible();
    await page.getByRole('checkbox', { name: 'Claim', exact: true }).click();
    await expect.poll(() => nodeCount(page)).toBe(11);

    hygiene.assertClean(`a02-network-filter-${testInfo.project.name}`);
    assertNoForeignNetwork(session, 'a02-network-filter');
    expect(session.audit.every((entry) => entry.method === 'GET')).toBe(true);
  });

  test('replaced query data updates the graph and clears a stale inspector', async (
    { page },
    testInfo
  ) => {
    const hygiene = attachPageHygiene(page);
    const overrides = networkOverrides();
    const session = await installApiMock(page, { overrides });
    await gotoNetwork(page);
    await expect.poll(() => nodeCount(page)).toBe(11);

    await page.getByRole('button', { name: 'Select claim cl-net-reported' }).click();
    await expect(page.getByTestId('network-inspector')).toBeVisible();

    overrides.claimsOverview.body = {
      claims: CLAIMS.filter((claim) => claim.id !== 'cl-net-reported').concat([
        {
          id: 'cl-net-replacement',
          text: 'Gate replacement claim recorded by a later read.',
          verificationStatus: 'confirmed',
          type: 'fact',
          controversyScore: null,
          supportCount: 0,
          opposeCount: 0,
          sourceDiversityCount: 0,
          claimSignature: 'sig-net-replacement',
          narrativeClusterId: null,
          verificationProvenance: 'unknown',
          evidence: [],
        } as unknown as (typeof CLAIMS)[number],
      ]),
    };
    overrides.evidence.body = EVIDENCE.filter((item) => item.id !== 'ev-net-reported');

    // No manual refresh here: the 15s poll is the reader that must pick this up,
    // so the assertion below waits for it rather than short-circuiting the path.
    await expect
      .poll(() => page.locator('.react-flow__node[data-id="claim-cl-net-replacement"]').count(), {
        timeout: 30_000,
      })
      .toBe(1);
    await expect
      .poll(() => page.locator('.react-flow__node[data-id="claim-cl-net-reported"]').count())
      .toBe(0);
    // The inspector no longer shows a claim that the current read does not carry.
    await expect(page.getByTestId('network-inspector')).toHaveCount(0);
    await expect(page.getByText('Select a node to view details')).toBeVisible();
    // 5 claims (one replacement), 4 passages, 1 inferred mention.
    await expect.poll(() => nodeCount(page)).toBe(10);
    await expect.poll(() => edgeCount(page)).toBe(5);

    hygiene.assertClean(`a02-network-poll-${testInfo.project.name}`);
    assertNoForeignNetwork(session, 'a02-network-poll');
    expect(session.audit.every((entry) => entry.method === 'GET')).toBe(true);
  });

  test('375px orders graph and selected evidence before filters and keeps the keyboard rail', async (
    { page },
    testInfo
  ) => {
    const hygiene = attachPageHygiene(page);
    const session = await installApiMock(page, { overrides: networkOverrides() });
    await gotoNetwork(page);
    await expect.poll(() => nodeCount(page)).toBe(11);

    // --- 375px: graph and selected evidence before secondary filters -------
    await page.setViewportSize({ width: 375, height: 812 });
    const graphPanel = page.getByTestId('network-graph-panel');
    const filtersPanel = page.getByTestId('network-filters');
    await expect(graphPanel).toBeVisible();
    await expect(filtersPanel).toBeVisible();
    const graphBox = (await graphPanel.boundingBox())!;
    const filtersBox = (await filtersPanel.boundingBox())!;
    expect(graphBox.y).toBeLessThan(filtersBox.y);

    const narrowCanvas = (await page.getByTestId('network-canvas').boundingBox())!;
    expect(narrowCanvas.width).toBeGreaterThan(280);
    expect(narrowCanvas.height).toBeGreaterThan(240);

    // Selected evidence sits before the secondary filters too.
    await page.getByRole('button', { name: 'Select claim cl-net-contradicts' }).click();
    const inspectorBox = (await page.getByTestId('network-inspector').boundingBox())!;
    expect(inspectorBox.y).toBeLessThan(filtersBox.y);

    // Keyboard access: the node rail is operable and reports its state.
    const railButton = page.getByRole('button', { name: 'Select claim cl-net-support' });
    await railButton.focus();
    await page.keyboard.press('Enter');
    await expect(railButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('network-inspector')).toContainText('support claim');

    // Every filter control is reachable and labelled at this width.
    for (const label of ['Claim', 'Evidence', 'Party']) {
      await expect(page.getByRole('checkbox', { name: label, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: 'Reset filters' })).toBeVisible();

    const overflow = await assertNoHorizontalOverflow(page, 'a02-network-375');
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth + 1);

    hygiene.assertClean(`a02-network-375-${testInfo.project.name}`);
    assertNoForeignNetwork(session, 'a02-network-375');
    expect(session.audit.every((entry) => entry.method === 'GET')).toBe(true);
  });
});
