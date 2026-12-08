import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { appRoutes } from './routes';

/**
 * A03 — historical selector guard on every case route.
 *
 * This suite renders the real route registry in a memory router, so the
 * specialized top-level routes (`pipeline`, `network`, `sources`, `narratives`)
 * are resolved exactly as the browser resolves them. The guard must decide
 * before any page reader mounts: a blocked URL carries the pin, explains it and
 * offers the explicit escape, and issues no current case/view read.
 */

const apiMocks = vi.hoisted(() => ({
  getCaseDetail: vi.fn(),
  getPipelineStatus: vi.fn(),
  getRunHistoryForCase: vi.fn(),
  getClaimsForCase: vi.fn(),
  getClaimsOverviewForCase: vi.fn(),
  getEvidenceForCase: vi.fn(),
  getPartiesForCase: vi.fn(),
  getTimelineForCase: vi.fn(),
  getCaseSources: vi.fn(),
}));

vi.mock('../services/api', () => apiMocks);

// React Flow needs a real layout engine; the guard is what this suite proves.
vi.mock('../components/data-visualization/NetworkGraph', () => ({
  NetworkGraph: () => <div data-testid="network-graph-stub" />,
}));

type MockKey = keyof typeof apiMocks;

interface RouteCase {
  id: string;
  path: string;
  label: string;
  heading: string;
  /** The read that proves the intended current view mounted after the escape. */
  read: MockKey;
}

const ROUTE_CASES: RouteCase[] = [
  {
    id: 'pipeline',
    path: '/cases/case-gate/pipeline',
    label: 'Pipeline',
    heading: 'Pipeline Monitor',
    read: 'getPipelineStatus',
  },
  {
    id: 'network',
    path: '/cases/case-gate/network',
    label: 'Network',
    heading: 'Corroboration Network',
    read: 'getClaimsForCase',
  },
  {
    id: 'sources',
    path: '/cases/case-gate/sources',
    label: 'Sources',
    heading: 'Source Analysis',
    read: 'getCaseSources',
  },
  {
    id: 'narratives',
    path: '/cases/case-gate/narratives',
    label: 'Narratives',
    heading: 'Narrative Landscape',
    read: 'getClaimsOverviewForCase',
  },
];

interface BlockedSelector {
  id: string;
  search: string;
  explanation: string;
  reason?: RegExp;
}

const BLOCKED_SELECTORS: BlockedSelector[] = [
  {
    id: 'valid-unsupported-pin',
    search: '?snapshot=snap-gate-1',
    explanation: 'Unsupported historical view',
    reason: /snap-gate-1/,
  },
  {
    id: 'blank-snapshot',
    search: '?snapshot=',
    explanation: 'Invalid historical selector',
    reason: /empty/i,
  },
  {
    id: 'conflicting-duplicate-snapshot',
    search: '?snapshot=snap-a&snapshot=snap-b',
    explanation: 'Invalid historical selector',
    reason: /snap-a.*snap-b/s,
  },
];

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderApp(initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationProbe />
        <Suspense fallback={<div>route loading</div>}>
          <Routes>
            {appRoutes.map((route) => (
              <Route key={route.path} path={route.path} element={route.element} />
            ))}
          </Routes>
        </Suspense>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const requestedLocation = () => screen.getByTestId('location').textContent;

/** Minimal case detail for the workspace chrome of a supported historical view. */
const CASE_DETAIL = {
  case: {
    id: 'case-gate',
    query: 'Gate Case',
    conflictDomain: 'Water',
    status: 'investigating',
    stage: 'INVESTIGATE',
    counts: { articles: 3, events: 2, reviewItems: 1 },
    automationMode: 'safe',
    hasNewMaterial: true,
    openExceptionsCount: 1,
    lastUpdated: null,
    reportPath: null,
  },
  tabs: {
    claims: [],
    evidence: [],
    exceptions: [],
    parties: [],
    timeline: [],
    runHistory: [],
    narratives: [],
    report: { status: 'pending', markdownPath: null, markdownContent: null, manifestPath: null },
  },
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Lazy route chunks may load slower when the whole suite runs in parallel. */
const LAZY_TIMEOUT = { timeout: 5000 };

/** Every mocked read still pending: any current-view mount is observable. */
const expectNoCurrentReads = () => {
  const called = Object.entries(apiMocks)
    .filter(([, mock]) => mock.mock.calls.length > 0)
    .map(([name, mock]) => `${name}(${mock.mock.calls.length})`);
  expect(called).toEqual([]);
};

describe('A03 — route-level historical selector guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const mock of Object.values(apiMocks)) {
      // Pending forever unless a test supplies data: a mounted reader is visible
      // as a call, without letting a late response hide the failure.
      mock.mockImplementation(() => new Promise(() => {}));
    }
  });

  it.each(ROUTE_CASES)(
    '$label mounts its intended current reader when the route is unpinned',
    async (routeCase) => {
      renderApp(routeCase.path);

      expect(
        await screen.findByRole(
          'heading',
          { name: routeCase.heading, level: 1 },
          LAZY_TIMEOUT
        )
      ).toBeDefined();
      expect(requestedLocation()).toBe(routeCase.path);
      expect(apiMocks[routeCase.read]).toHaveBeenCalledTimes(1);
    }
  );

  describe.each(ROUTE_CASES)('$label', (routeCase) => {
    it.each(BLOCKED_SELECTORS)(
      'blocks $id before any current read and keeps the pinned URL',
      async (selector) => {
        const pinned = `${routeCase.path}${selector.search}`;
        renderApp(pinned);

        expect(
          await screen.findByText(selector.explanation, {}, LAZY_TIMEOUT)
        ).toBeDefined();
        if (selector.reason) {
          const alert = screen.getByRole('alert');
          expect(alert.textContent ?? '').toMatch(selector.reason);
        }

        await settle();

        // The requested URL still carries the pin; nothing canonicalized it away.
        expect(requestedLocation()).toBe(pinned);

        // The explanation and its explicit escape are visible.
        const escape = screen.getByRole('link', {
          name: `Open current ${routeCase.label}`,
        });
        expect(escape.getAttribute('href')).toBe(routeCase.path);

        // No current case/view reader (and therefore no poller) mounted.
        expectNoCurrentReads();
      }
    );

    it('the explicit escape removes the pin and mounts the intended reader', async () => {
      const pinned = `${routeCase.path}?snapshot=snap-gate-1`;
      renderApp(pinned);

      const escape = await screen.findByRole(
        'link',
        { name: `Open current ${routeCase.label}` },
        LAZY_TIMEOUT
      );
      expect(requestedLocation()).toBe(pinned);

      fireEvent.click(escape);

      await waitFor(() => expect(requestedLocation()).toBe(routeCase.path), LAZY_TIMEOUT);
      expect(
        await screen.findByRole(
          'heading',
          { name: routeCase.heading, level: 1 },
          LAZY_TIMEOUT
        )
      ).toBeDefined();
      expect(apiMocks[routeCase.read]).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Unsupported historical view')).toBeNull();
    });
  });

  it('blocks a wildcard workspace view before the current case-detail read', async () => {
    renderApp('/cases/case-gate/timeline?snapshot=snap-gate-1');

    expect(
      await screen.findByText('Unsupported historical view', {}, LAZY_TIMEOUT)
    ).toBeDefined();
    await settle();

    expect(requestedLocation()).toBe('/cases/case-gate/timeline?snapshot=snap-gate-1');
    // The workspace's own current-only case-detail poll is not mounted either.
    expectNoCurrentReads();
  });

  it('keeps a snapshot-aware evidence deep link on its pinned reader', async () => {
    apiMocks.getCaseDetail.mockResolvedValue(CASE_DETAIL);
    renderApp('/cases/case-gate/evidence?snapshot=snap-gate-1&evidence=ev-gate-1');

    expect(
      await screen.findByText('Historical evidence view', {}, LAZY_TIMEOUT)
    ).toBeDefined();
    // The pinned evidence reader mounted; the current gallery did not.
    expect(apiMocks.getEvidenceForCase).not.toHaveBeenCalled();
  });

  it('keeps the legacy citation-only redirect from a specialized route', async () => {
    renderApp('/cases/case-gate/pipeline?citation=cit-gate-1');

    await waitFor(
      () =>
        expect(requestedLocation()).toBe('/cases/case-gate/evidence?citation=cit-gate-1'),
      LAZY_TIMEOUT
    );
    await settle();
    // The dedicated page never mounted while the redirect was pending.
    expect(apiMocks.getPipelineStatus).not.toHaveBeenCalled();
  });

  it('keeps the snapshot/citation conflict as an explicit choice', async () => {
    renderApp(
      '/cases/case-gate/evidence?snapshot=snap-gate-1&citation=cit-gate-1'
    );

    expect(
      await screen.findByText(
        'Snapshot and citation selectors conflict',
        {},
        LAZY_TIMEOUT
      )
    ).toBeDefined();
    expect(screen.getByRole('link', { name: /Keep snapshot/ })).toBeDefined();
    expect(
      screen.getByRole('link', { name: 'Open frozen citation by ID' })
    ).toBeDefined();
    await settle();
    expectNoCurrentReads();
  });
});
