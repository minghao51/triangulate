import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import RunHistoryTab from './RunHistoryTab';
import CaseIntelligenceCenter from '../CaseIntelligenceCenter';
import { useCaseStore } from '../../stores/case-store';
import type {
  InvestigationRun,
  InvestigationRunList,
  RunHistoryItem,
} from '../../types/backend-models';

const apiMocks = vi.hoisted(() => ({
  getRunHistoryForCase: vi.fn(),
  getInvestigationRuns: vi.fn(),
  getCaseDetail: vi.fn(),
}));

// Spread the real module so unrelated readers stay defined, then override the
// few the run-history reader uses.
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return { ...actual, ...apiMocks };
});

const makeRun = (id: string, overrides: Partial<RunHistoryItem> = {}): RunHistoryItem => ({
  id,
  stage: 'RETRIEVE',
  model: 'rss-fetcher',
  durationMs: 1200,
  status: 'success',
  fallbackCount: 0,
  parseFailureCount: 0,
  timestamp: '2026-03-19T10:00:00Z',
  message: null,
  ...overrides,
});

const makeGroupedRun = (overrides: Partial<InvestigationRun> = {}): InvestigationRun => ({
  id: 'grouped-run-1',
  caseId: 'case-1',
  sequence: 1,
  trigger: 'initial',
  requestedStartStage: 'RETRIEVE',
  status: 'succeeded',
  coverage: 'complete_requested_scope',
  startedAt: '2026-03-19T10:00:00Z',
  completedAt: '2026-03-19T10:05:00Z',
  predecessorRunId: null,
  baselineSnapshotId: null,
  resultSnapshotId: 'snap-1',
  snapshotId: 'snap-1',
  errorMessage: null,
  ...overrides,
});

const groupedList = (items: InvestigationRun[]): InvestigationRunList => ({
  items,
  total: items.length,
  limit: 50,
  offset: 0,
  hasMore: false,
});

const baseCaseDetail = {
  case: {
    id: 'case-1',
    query: 'Example Case',
    conflictDomain: 'Energy Security',
    status: 'review ready',
    stage: 'REVIEW',
    counts: { articles: 0, events: 0, reviewItems: 0 },
    automationMode: 'safe',
    hasNewMaterial: false,
    openExceptionsCount: 0,
    lastUpdated: '2026-03-19T10:00:00Z',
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
    report: {
      status: 'pending',
      markdownPath: null,
      markdownContent: null,
      manifestPath: null,
    },
  },
};

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderRuns(caseId: string, queryClient: QueryClient = newClient()) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/cases/${caseId}/run-history`]}>
        <RunHistoryTab caseId={caseId} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const LocationProbe = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
};

function renderCaseRoute(entry: string) {
  return render(
    <QueryClientProvider client={newClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route
            path="/cases/:id/*"
            element={
              <>
                <LocationProbe />
                <CaseIntelligenceCenter />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useCaseStore.getState().clearActiveCase();
  apiMocks.getInvestigationRuns.mockResolvedValue(groupedList([]));
  apiMocks.getCaseDetail.mockResolvedValue(baseCaseDetail);
});

describe('RunHistoryTab reader states', () => {
  it('shows the shared loading state, then the run rows', async () => {
    let resolveRuns: (value: RunHistoryItem[]) => void = () => {};
    apiMocks.getRunHistoryForCase.mockReturnValue(
      new Promise<RunHistoryItem[]>((resolve) => {
        resolveRuns = resolve;
      })
    );

    const { container } = renderRuns('case-1');
    expect(container.querySelector('[data-state="loading"]')?.textContent).toContain('Loading recorded data');
    expect(container.querySelector('table')).toBeNull();

    await (async () => resolveRuns([makeRun('run-1')]))();

    expect(await screen.findByText('RETRIEVE')).toBeDefined();
    expect(container.querySelector('[data-state]')).toBeNull();
    expect(container.querySelectorAll('.history-row')).toHaveLength(1);
  });

  it('renders a distinct empty state instead of an empty table', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([]);

    const { container } = renderRuns('case-1');

    expect(
      await screen.findByText('No pipeline runs have been recorded for this case yet.')
    ).toBeDefined();
    expect(container.querySelector('[data-state="empty"]')).not.toBeNull();
    expect(container.querySelector('table')).toBeNull();
  });

  it('renders a retryable network error and recovers on retry', async () => {
    apiMocks.getRunHistoryForCase.mockRejectedValueOnce(new Error('run history 500'));

    const { container } = renderRuns('case-1');

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('run history 500');
    expect(container.querySelector('[data-state="network-error"]')).not.toBeNull();

    apiMocks.getRunHistoryForCase.mockResolvedValueOnce([makeRun('run-2', { stage: 'ARBITRATE' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('ARBITRATE')).toBeDefined();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

describe('RunHistoryTab identifier labelling', () => {
  it('labels stage-attempt IDs and grouped-run IDs as different identifiers', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([
      makeRun('stage-attempt-0001', { stage: 'RETRIEVE' }),
    ]);
    apiMocks.getInvestigationRuns.mockResolvedValue(
      groupedList([
        makeGroupedRun({ id: 'grouped-run-0002', sequence: 2, trigger: 'rerun' }),
      ])
    );

    const first = renderRuns('case-1');
    const { container } = first;

    expect(await screen.findByText('RETRIEVE')).toBeDefined();

    const stageSection = await screen.findByRole('region', { name: 'Stage attempts' });
    const groupedSection = await screen.findByRole('region', {
      name: 'Grouped investigation runs',
    });

    // Each identifier kind carries its own label.
    expect(stageSection.textContent).toContain('Stage attempt ID');
    expect(groupedSection.textContent).toContain('Grouped run ID');
    expect(groupedSection.textContent).toContain('Grouped run #2');

    const stageId = stageSection.querySelector('[data-id-kind="stage-attempt-id"]');
    const groupedId = groupedSection.querySelector('[data-id-kind="grouped-run-id"]');
    expect(stageId?.getAttribute('title')).toBe('stage-attempt-0001');
    expect(groupedId?.getAttribute('title')).toBe('grouped-run-0002');

    // The two kinds never bleed into each other's section.
    expect(stageSection.textContent).not.toContain('grouped-run-0002');
    expect(groupedSection.textContent).not.toContain('stage-attempt-0001');
    expect(stageSection.textContent).not.toContain('Grouped run ID');
    expect(groupedSection.textContent).not.toContain('Stage attempt ID');

    // A run reference is only a recording reference: never an actor or a cause.
    const allText = container.textContent ?? '';
    expect(allText).not.toMatch(/actor|author|caused by|changed by|attributed to/i);

    // An empty grouped list states that grouped runs are unknown instead of
    // inventing them.
    first.unmount();
    apiMocks.getInvestigationRuns.mockResolvedValue(groupedList([]));
    renderRuns('case-1');
    expect(
      await screen.findByText(
        'No grouped investigation runs have been recorded for this case.'
      )
    ).toBeDefined();
  });
});

describe('grouped-run frozen-report link (X02/F20)', () => {
  it('links each recorded grouped run to the report tab pinned to that run', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([makeRun('stage-attempt-0001')]);
    apiMocks.getInvestigationRuns.mockResolvedValue(
      groupedList([
        makeGroupedRun({ id: 'grouped-run-0002', sequence: 2, status: 'succeeded' }),
      ])
    );

    const { container } = renderRuns('case-1');

    const groupedSection = await screen.findByRole('region', {
      name: 'Grouped investigation runs',
    });
    const link = await screen.findByTestId('history-grouped-report-link-grouped-run-0002');
    expect(link.getAttribute('href')).toBe('/cases/case-1/report?reportRun=grouped-run-0002');

    // The link is an explicit pin; it never claims a report exists and it
    // leaves the stage-attempt table and identifier semantics untouched.
    expect(groupedSection.textContent).toContain('View frozen report');
    expect(groupedSection.textContent).toContain('explicit');
    expect(groupedSection.textContent).toContain('no-report');
    expect(container.querySelectorAll('.history-row')).toHaveLength(1);
    expect(container.querySelector('[data-id-kind="stage-attempt-id"]')?.textContent).toBe(
      'stage-atte…'
    );
    expect(groupedSection.textContent).not.toMatch(
      /latest|most recent|previous report|chain[\s-]?of[\s-]?custody|custody|verified/i
    );
  });
});

describe('current-only historical boundary', () => {
  it('gates a snapshot selector on run history before any view fetch, and only "Open current" strips it', async () => {
    renderCaseRoute('/cases/case-1/run-history?snapshot=snap-1');

    expect(await screen.findByText('Unsupported historical view')).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Nothing was fetched for the current-only view while the selector is shown.
    expect(apiMocks.getRunHistoryForCase).not.toHaveBeenCalled();
    expect(apiMocks.getInvestigationRuns).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Pipeline Execution History' })).toBeNull();
    // The historical selector is never silently dropped to reveal live data.
    expect(screen.getByTestId('location').textContent).toBe(
      '/cases/case-1/run-history?snapshot=snap-1'
    );

    const openCurrent = screen.getByRole('link', { name: 'Open current Run history' });
    expect(openCurrent.getAttribute('href')).toBe('/cases/case-1/run-history');

    fireEvent.click(openCurrent);

    expect(await screen.findByRole('heading', { name: 'Pipeline Execution History' })).toBeDefined();
    await waitFor(() => expect(apiMocks.getRunHistoryForCase).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('location').textContent).toBe('/cases/case-1/run-history');
  });
});

// ---------------------------------------------------------------------------
// A04 — reader quality: statuses, durations, exact time, grouped loading,
// pagination and explicit (never inferred) linkage.
// ---------------------------------------------------------------------------

describe('RunHistoryTab status, duration and time truthfulness', () => {
  it('renders success, error, running, pending, skipped and unknown distinctly', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([
      makeRun('st-1', { status: 'success' }),
      makeRun('st-2', { status: 'error' }),
      makeRun('st-3', { status: 'running' }),
      makeRun('st-4', { status: 'pending' }),
      makeRun('st-5', { status: 'skipped' }),
      makeRun('st-6', { status: 'some_new_status' as never }),
    ]);

    const { container } = renderRuns('case-1');
    await waitFor(() => expect(container.querySelector('[data-run-status]')).not.toBeNull());

    const kinds = Array.from(container.querySelectorAll('[data-run-status]')).map((element) =>
      element.getAttribute('data-run-status')
    );
    expect(kinds).toEqual(['success', 'error', 'running', 'pending', 'skipped', 'unknown']);

    for (const label of ['Succeeded', 'Error', 'Running', 'Pending', 'Skipped', 'Unknown status']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }

    // The unknown raw status is preserved as a detail, never silently dropped.
    expect(container.textContent).toContain('some_new_status');
    // Only the recorded error is painted with the error tone.
    expect(container.querySelectorAll('[data-run-status].history-status--error')).toHaveLength(1);
    expect(container.querySelector('[data-run-status="skipped"]')?.className).not.toContain(
      'history-status--error'
    );
    expect(container.querySelector('[data-run-status="unknown"]')?.className).not.toContain(
      'history-status--error'
    );
  });

  it('shows a recorded message as a detail rather than as the status', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([
      makeRun('msg-1', { status: 'error', message: 'parse failure: no date' }),
    ]);

    const { container } = renderRuns('case-1');
    await screen.findByText('RETRIEVE');

    const status = container.querySelector('[data-run-status="error"]');
    expect(status?.textContent).toContain('Error');
    expect(status?.textContent).not.toContain('parse failure');

    const detail = container.querySelector('[data-run-detail="msg-1"]');
    expect(detail?.textContent).toContain('parse failure: no date');
    expect(detail?.hasAttribute('title') || detail?.tagName === 'DETAILS').toBe(true);
  });

  it('renders recorded zero, missing and invalid durations differently', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([
      makeRun('dur-zero', { durationMs: 0 }),
      makeRun('dur-missing', { durationMs: null }),
      makeRun('dur-bad', { durationMs: -5 }),
      makeRun('dur-inf', { durationMs: Number.POSITIVE_INFINITY }),
    ]);

    const { container } = renderRuns('case-1');
    await waitFor(() => expect(container.querySelector('[data-duration-for]')).not.toBeNull());

    const cell = (id: string) => container.querySelector(`[data-duration-for="${id}"]`);
    expect(cell('dur-zero')?.getAttribute('data-duration-kind')).toBe('zero');
    expect(cell('dur-zero')?.textContent).toBe('0.00s');
    expect(cell('dur-missing')?.getAttribute('data-duration-kind')).toBe('missing');
    expect(cell('dur-missing')?.textContent).toBe('Not recorded');
    expect(cell('dur-bad')?.getAttribute('data-duration-kind')).toBe('invalid');
    expect(cell('dur-bad')?.textContent).toBe('Invalid duration');
    expect(cell('dur-inf')?.getAttribute('data-duration-kind')).toBe('invalid');
    expect(container.textContent).not.toMatch(/NaN|Infinity/);
  });

  it('renders an exact machine time plus readable local time', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([makeRun('time-1')]);

    const { container } = renderRuns('case-1');
    await screen.findByText('RETRIEVE');

    const time = container.querySelector('time[datetime="2026-03-19T10:00:00.000Z"]');
    expect(time).not.toBeNull();
    expect(time?.textContent).toContain(
      new Date('2026-03-19T10:00:00Z').toLocaleString()
    );
    // The exact UTC value is reachable as text, not only in a tooltip.
    expect(container.textContent).toContain('2026-03-19T10:00:00.000Z');
  });

  it('does not crash on invalid legacy timestamps and labels them invalid', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([
      makeRun('bad-1', { timestamp: 'not-a-date' }),
      makeRun('bad-2', { timestamp: '2026-13-45T99:99:99Z' }),
      makeRun('bad-3', { timestamp: null }),
    ]);

    const { container } = renderRuns('case-1');

    // The stable rows still render; the bad timestamps are labelled, not guessed.
    expect(await screen.findAllByText('Invalid recorded time')).toHaveLength(2);
    expect(container.textContent).toContain('not-a-date');
    expect(container.textContent).not.toContain('Invalid Date');
    expect(container.querySelector('[data-time-kind="missing"]')).not.toBeNull();
  });
});

describe('RunHistoryTab grouped-run loading, ordering and pagination', () => {
  const PAGE = 25;
  const pageOfRuns = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) =>
      makeGroupedRun({ id: `grouped-${from + index}`, sequence: from + index })
    );

  it('distinguishes grouped loading from an empty grouped list', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([makeRun('run-1')]);
    let resolveGrouped: (value: InvestigationRunList) => void = () => {};
    apiMocks.getInvestigationRuns.mockReturnValue(
      new Promise<InvestigationRunList>((resolve) => {
        resolveGrouped = resolve;
      })
    );

    const { container } = renderRuns('case-1');

    expect(
      await screen.findByText(/Loading grouped investigation runs/i)
    ).toBeDefined();
    expect(
      screen.queryByText('No grouped investigation runs have been recorded for this case.')
    ).toBeNull();
    expect(container.querySelector('[data-grouped-state="loading"]')).not.toBeNull();

    await (async () => resolveGrouped(groupedList([])))();

    expect(
      await screen.findByText('No grouped investigation runs have been recorded for this case.')
    ).toBeDefined();
    expect(container.querySelector('[data-grouped-state="empty"]')).not.toBeNull();
    expect(container.querySelector('[data-grouped-state="loading"]')).toBeNull();
  });

  it('orders grouped runs by recorded sequence, never by array position', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([makeRun('run-1')]);
    // Deliberately out of order: the reader orders by the recorded sequence.
    apiMocks.getInvestigationRuns.mockResolvedValue({
      items: pageOfRuns(1, 3).reverse(),
      total: 3,
      limit: PAGE,
      offset: 0,
      hasMore: false,
    });

    const { container } = renderRuns('case-1');
    await screen.findByText(/Showing grouped runs 1–3 of 3/i);

    const sequences = Array.from(
      container.querySelectorAll('[data-grouped-sequence]')
    ).map((element) => Number(element.getAttribute('data-grouped-sequence')));
    expect(sequences).toEqual([3, 2, 1]);
  });

  it('pages older grouped runs with the existing limit/offset API', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([makeRun('run-1')]);
    apiMocks.getInvestigationRuns.mockResolvedValueOnce({
      items: pageOfRuns(36, 25),
      total: 60,
      limit: PAGE,
      offset: 0,
      hasMore: true,
    });

    const queryClient = newClient();
    renderRuns('case-1', queryClient);

    expect(await screen.findByText(/Showing grouped runs 1–25 of 60/i)).toBeDefined();
    expect(apiMocks.getInvestigationRuns).toHaveBeenCalledWith('case-1', {
      limit: PAGE,
      offset: 0,
    });
    const cached = queryClient
      .getQueryCache()
      .getAll()
      .filter((query) => query.queryKey[0] === 'investigation-runs');
    expect(cached).toHaveLength(1);
    expect(cached[0].queryKey).toEqual([
      'investigation-runs',
      'case-1',
      { limit: PAGE, offset: 0 },
    ]);
    expect(
      (screen.getByRole('button', { name: /previous page of grouped runs/i }) as HTMLButtonElement)
        .disabled
    ).toBe(true);

    apiMocks.getInvestigationRuns.mockResolvedValueOnce({
      items: pageOfRuns(11, 25),
      total: 60,
      limit: PAGE,
      offset: 25,
      hasMore: true,
    });

    fireEvent.click(screen.getByRole('button', { name: /next page of grouped runs/i }));

    expect(await screen.findByText(/Showing grouped runs 26–50 of 60/i)).toBeDefined();
    expect(apiMocks.getInvestigationRuns).toHaveBeenLastCalledWith('case-1', {
      limit: PAGE,
      offset: 25,
    });
  });

  it('clamps the page into range when the recorded total shrinks', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([makeRun('run-1')]);
    apiMocks.getInvestigationRuns.mockResolvedValueOnce({
      items: pageOfRuns(6, 25),
      total: 30,
      limit: PAGE,
      offset: 0,
      hasMore: true,
    });
    renderRuns('case-1');

    await screen.findByText(/Showing grouped runs 1–25 of 30/i);
    apiMocks.getInvestigationRuns.mockResolvedValueOnce({
      items: pageOfRuns(1, 5),
      total: 30,
      limit: PAGE,
      offset: 25,
      hasMore: false,
    });
    fireEvent.click(screen.getByRole('button', { name: /next page of grouped runs/i }));
    await screen.findByText(/Showing grouped runs 26–30 of 30/i);

    // The recorded total shrank: page 2 no longer exists, so it clamps to page 1.
    apiMocks.getInvestigationRuns.mockResolvedValue({
      items: pageOfRuns(1, 3),
      total: 3,
      limit: PAGE,
      offset: 0,
      hasMore: false,
    });
    fireEvent.click(screen.getByRole('button', { name: /refresh grouped runs/i }));

    expect(await screen.findByText(/Showing grouped runs 1–3 of 3/i)).toBeDefined();
    expect(apiMocks.getInvestigationRuns).toHaveBeenLastCalledWith('case-1', {
      limit: PAGE,
      offset: 0,
    });
  });

  it('resets the page when the selected case changes', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([makeRun('run-1')]);
    apiMocks.getInvestigationRuns.mockResolvedValue({
      items: pageOfRuns(6, 25),
      total: 60,
      limit: PAGE,
      offset: 0,
      hasMore: true,
    });

    const queryClient = newClient();
    const result = renderRuns('case-1', queryClient);
    await screen.findByText(/Showing grouped runs 1–25 of 60/i);

    apiMocks.getInvestigationRuns.mockResolvedValueOnce({
      items: pageOfRuns(11, 25),
      total: 60,
      limit: PAGE,
      offset: 25,
      hasMore: true,
    });
    fireEvent.click(screen.getByRole('button', { name: /next page of grouped runs/i }));
    await screen.findByText(/Showing grouped runs 26–50 of 60/i);

    apiMocks.getInvestigationRuns.mockResolvedValueOnce({
      items: pageOfRuns(1, 2),
      total: 2,
      limit: PAGE,
      offset: 0,
      hasMore: false,
    });

    result.rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/cases/case-b/run-history']}>
          <RunHistoryTab caseId="case-b" />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByText(/Showing grouped runs 1–2 of 2/i)).toBeDefined();
    expect(apiMocks.getInvestigationRuns).toHaveBeenLastCalledWith('case-b', {
      limit: PAGE,
      offset: 0,
    });
  });

  it('never pairs a stage attempt with a grouped run without an explicit association', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([
      makeRun('stage-attempt-0001', { stage: 'RETRIEVE' }),
    ]);
    apiMocks.getInvestigationRuns.mockResolvedValue(
      groupedList([makeGroupedRun({ id: 'grouped-run-0002', sequence: 2 })])
    );

    const { container } = renderRuns('case-1');

    const groupedSection = await screen.findByRole('region', {
      name: 'Grouped investigation runs',
    });

    expect(groupedSection.textContent).not.toMatch(/groups the stage attempts below it/i);
    expect(groupedSection.textContent).toMatch(/does not expose an explicit association/i);
    // No row or link claims a stage attempt belongs to this grouped run.
    expect(container.querySelector('[data-stage-attempt-of]')).toBeNull();
    expect(screen.queryByText(/stage attempt 1 of grouped run/i)).toBeNull();
  });

  it('gives narrow readers a named, focusable scroll region', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([makeRun('run-1')]);

    const { container } = renderRuns('case-1');
    await screen.findByText('RETRIEVE');

    const region = container.querySelector('[data-scroll-region="stage-attempts"]');
    expect(region).not.toBeNull();
    expect(region?.getAttribute('role')).toBe('region');
    expect(region?.getAttribute('aria-label')).toMatch(/stage attempts/i);
    expect(region?.getAttribute('tabindex')).toBe('0');
  });

  it('reaches the named scroll region through the document tab order', async () => {
    apiMocks.getRunHistoryForCase.mockResolvedValue([makeRun('run-1')]);
    apiMocks.getInvestigationRuns.mockResolvedValue(
      groupedList([makeGroupedRun({ id: 'grouped-run-0002', sequence: 2 })])
    );

    const { container } = renderRuns('case-1');
    await screen.findByText('RETRIEVE');

    const region = screen.getByRole('region', { name: /^Stage attempts table/ });
    // jsdom has no sequential focus navigation, so the walk applies the
    // browser Tab rule: elements in source order whose tabIndex is not negative
    // and that are not disabled.
    const stops = Array.from(
      container.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [tabindex]'
      )
    ).filter(
      (element) =>
        element.tabIndex >= 0 &&
        !element.hasAttribute('disabled') &&
        !element.hasAttribute('hidden') &&
        element.getAttribute('aria-hidden') !== 'true'
    );

    const regionIndex = stops.indexOf(region);
    expect(regionIndex).toBeGreaterThan(-1);
    // The grouped-run pager controls precede the table in source order, so a
    // keyboard user tabs through them and still reaches the scroll region.
    expect(regionIndex).toBeGreaterThan(0);
    expect(stops.indexOf(region)).toBe(regionIndex);

    for (const stop of stops.slice(0, regionIndex + 1)) {
      stop.focus();
      expect(document.activeElement).toBe(stop);
    }
    expect(document.activeElement).toBe(region);
  });
});
