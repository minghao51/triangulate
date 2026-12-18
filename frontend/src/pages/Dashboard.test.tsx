import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import Dashboard from './Dashboard';
import type { TopicCase } from '../types/backend-models';

const apiMocks = vi.hoisted(() => ({
  getCases: vi.fn(),
  getMonitoringSummary: vi.fn(),
  getCaseDetail: vi.fn(),
}));

vi.mock('../services/api', () => apiMocks);

const makeCase = (overrides: Partial<TopicCase> & Pick<TopicCase, 'id' | 'query'>): TopicCase => ({
  conflictDomain: 'Water',
  status: 'investigating',
  stage: 'INVESTIGATE',
  counts: { articles: 0, events: 0, reviewItems: 0 },
  automationMode: 'safe',
  hasNewMaterial: false,
  openExceptionsCount: 0,
  lastUpdated: '2026-03-19T10:00:00Z',
  ...overrides,
});

/**
 * Deliberately scrambled so the rendered order can only come from the recorded
 * counts comparator, never from payload order.
 */
const cases: TopicCase[] = [
  makeCase({ id: 'case-zz', query: 'No recorded signal' }),
  makeCase({
    id: 'case-aa',
    query: 'Material recorded',
    hasNewMaterial: true,
    counts: { articles: 1, events: 1, reviewItems: 0 },
  }),
  makeCase({
    id: 'case-bb',
    query: 'Exceptions recorded',
    openExceptionsCount: 3,
    counts: { articles: 1, events: 1, reviewItems: 0 },
  }),
  makeCase({
    id: 'case-yy',
    query: 'Second zero-signal case',
  }),
  makeCase({
    id: 'case-cc',
    query: 'Review items recorded',
    counts: { articles: 5, events: 2, reviewItems: 2 },
  }),
  makeCase({
    id: 'case-dd',
    query: 'Most material',
    counts: { articles: 9, events: 9, reviewItems: 0 },
  }),
];

const EXPECTED_ORDER = [
  'Exceptions recorded',
  'Material recorded',
  'Review items recorded',
  'Most material',
  // Identical recorded counts: broken by case id (case-yy before case-zz).
  'Second zero-signal case',
  'No recorded signal',
];

const summary = {
  cases: {},
  review: { open_exceptions: 3 },
  pipeline: { avg_duration_ms: 1200 },
  intake: {},
  evaluation: { avg_overall_score: 0.72 },
};

function renderDashboard() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Dashboard — observed totals, no KPI tiles', () => {
  // Two cases: the concept's own pane shape (cases · articles / events · review
  // items) pinned against a fixture whose row counts are unambiguous.
  const twoCases: TopicCase[] = [
    makeCase({
      id: 'case-1',
      query: 'First observed case',
      counts: { articles: 3, events: 1, reviewItems: 0 },
    }),
    makeCase({
      id: 'case-2',
      query: 'Second observed case',
      counts: { articles: 9, events: 6, reviewItems: 2 },
    }),
  ];

  const emptySummary = {
    cases: {},
    review: {},
    pipeline: {},
    intake: {},
    evaluation: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.getCases.mockResolvedValue(twoCases);
    apiMocks.getMonitoringSummary.mockResolvedValue(emptySummary);
  });

  it('renders the observed-totals lines from already-loaded rows', async () => {
    renderDashboard();
    const totals = await screen.findByTestId('dashboard-observed-totals');

    expect(screen.getByText('Observed totals')).toBeDefined();
    expect(screen.getByTestId('dashboard-observed-material').textContent).toBe(
      '2 cases · 12 articles'
    );
    expect(screen.getByTestId('dashboard-observed-review').textContent).toBe(
      '7 events · 2 review items'
    );
    // The concept's own framing: these are rows, not a health claim.
    expect(totals.textContent).toContain('Counts are observed rows, not health');

    // Client fetch time and recorded observation time are separate labelled facts.
    const fetched = screen.getByTestId('dashboard-last-fetched');
    const observed = screen.getByTestId('dashboard-last-observed');
    expect(fetched.textContent).toContain('Last fetched');
    expect(fetched.textContent).toContain('client request time');
    expect(observed.textContent).toContain('Last observed');
    expect(observed.textContent).toContain('recorded server observation');
    expect(observed.textContent).toContain(
      new Date('2026-03-19T10:00:00Z').toLocaleString()
    );
    expect(fetched).not.toBe(observed);

    // Two reads only, each once: the pane adds no request.
    expect(apiMocks.getCases).toHaveBeenCalledTimes(1);
    expect(apiMocks.getMonitoringSummary).toHaveBeenCalledTimes(1);
    expect(apiMocks.getCaseDetail).not.toHaveBeenCalled();
  });

  it('keeps one source for review items when the summary reports a backlog', async () => {
    // The summary's review backlog covers a different scope than the loaded case
    // rows, so it must not silently replace the observed total for the same label.
    apiMocks.getMonitoringSummary.mockResolvedValue({
      ...emptySummary,
      review: { open_exceptions: 1, backlog: 5 },
    });
    renderDashboard();
    await screen.findByTestId('dashboard-observed-totals');

    expect(screen.getByTestId('dashboard-observed-review').textContent).toBe(
      '7 events · 2 review items'
    );
  });

  it('prints singular nouns for a one-row total', async () => {
    apiMocks.getCases.mockResolvedValue([twoCases[0]]);
    renderDashboard();
    await screen.findByTestId('dashboard-observed-totals');

    expect(screen.getByTestId('dashboard-observed-material').textContent).toBe(
      '1 case · 3 articles'
    );
    expect(screen.getByTestId('dashboard-observed-review').textContent).toBe(
      '1 event · 0 review items'
    );
  });
});

describe('Dashboard — two reads, counts-only queue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.getCases.mockResolvedValue(cases);
    apiMocks.getMonitoringSummary.mockResolvedValue(summary);
  });

  it('renders from the existing two queries with zero per-case detail reads', async () => {
    renderDashboard();

    expect(await screen.findByText('Investigation Dashboard')).toBeDefined();
    expect((await screen.findAllByTestId('dashboard-queue-item')).length).toBe(6);

    // Exactly the two preserved reads, each issued once.
    expect(apiMocks.getCases).toHaveBeenCalledTimes(1);
    expect(apiMocks.getMonitoringSummary).toHaveBeenCalledTimes(1);
    // No N+1 fan-out: the queue is built from list-DTO counts only.
    expect(apiMocks.getCaseDetail).not.toHaveBeenCalled();
  });

  it('orders the queue deterministically from recorded counts regardless of payload order', async () => {
    const titles = () =>
      screen
        .getAllByTestId('dashboard-queue-item')
        .map((item) => item.querySelector('.attention-query')?.textContent);

    const first = renderDashboard();
    await screen.findAllByTestId('dashboard-queue-item');
    expect(titles()).toEqual(EXPECTED_ORDER);
    first.unmount();

    apiMocks.getCases.mockResolvedValue([...cases].reverse());
    renderDashboard();
    await screen.findAllByTestId('dashboard-queue-item');

    // Reversed payload, identical order: the zero-signal pair is broken by id.
    expect(titles()).toEqual(EXPECTED_ORDER);
  });

  it('shows recorded reasons instead of invented priorities', async () => {
    renderDashboard();
    await screen.findAllByTestId('dashboard-queue-item');

    const queue = screen.getAllByTestId('dashboard-queue-item');
    expect(queue[0].textContent).toContain('3 open exceptions');
    expect(queue[0].textContent).toContain('1 recorded articles');
    expect(queue[1].textContent).toContain('new material recorded');
    expect(queue[2].textContent).toContain('2 recorded review items');
  });

  it('discloses recorded data as non-live and missing summary values as absent', async () => {
    renderDashboard();
    await screen.findAllByTestId('dashboard-queue-item');

    // The view states that the data is recorded and does not stream execution.
    const subtitle = screen.getByText(/Recorded case records and saved counts/i);
    expect(subtitle.textContent).toMatch(/does not stream live execution/i);

    const totals = screen.getByTestId('dashboard-observed-totals');
    expect(totals.textContent).toContain('Counts are observed rows, not health');

    // Health is disclosed as liveness only, not as a readiness signal.
    expect(screen.getByText(/liveness only/i)).toBeDefined();

    // The recorded summary labels where values come from and what is absent.
    expect(screen.getByText('Recorded Summary')).toBeDefined();
    expect(screen.getByText(/Missing values are shown as/i)).toBeDefined();
    expect(screen.getByText('Not provided by the API')).toBeDefined();
  });
});

describe('Dashboard — read failure and empty states', () => {
  const emptySummary = {
    cases: {},
    review: {},
    pipeline: {},
    intake: {},
    evaluation: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.getCases.mockResolvedValue([]);
    apiMocks.getMonitoringSummary.mockResolvedValue(emptySummary);
  });

  it('shows an explicit error when the case-list read fails', async () => {
    apiMocks.getCases.mockRejectedValueOnce(new Error('cases unavailable'));
    renderDashboard();

    expect(await screen.findByText('Failed to load cases: cases unavailable')).toBeDefined();
    expect(screen.queryByTestId('dashboard-queue-item')).toBeNull();
  });

  it('shows an explicit error when the monitoring summary read fails without zero or healthy summary values', async () => {
    apiMocks.getCases.mockResolvedValue([
      makeCase({ id: 'case-sum', query: 'Summary failure case', openExceptionsCount: 0 }),
    ]);
    apiMocks.getMonitoringSummary.mockRejectedValueOnce(new Error('summary unavailable'));
    renderDashboard();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'Failed to load recorded summary: summary unavailable'
    );

    // The successful case-list read still renders its data.
    expect(screen.getAllByTestId('dashboard-queue-item')).toHaveLength(1);
    expect(screen.getByTestId('dashboard-observed-material').textContent).toBe(
      '1 case · 0 articles'
    );

    // No zeroed or healthy summary fallback is presented for the failed read.
    expect(screen.queryByText('0 items')).toBeNull();
    expect(screen.queryByText('Not recorded')).toBeNull();
    expect(screen.queryByText('Not provided by the API')).toBeNull();
    expect(screen.queryByText('Exception Queue')).toBeNull();
  });

  it('renders the empty-dashboard states without inventing cases or health', async () => {
    renderDashboard();

    expect(await screen.findByText('No recorded cases')).toBeDefined();
    expect(screen.getByText('No recorded cases to queue')).toBeDefined();
    expect(screen.getByText('No cases yet')).toBeDefined();
    expect(screen.getByTestId('dashboard-observed-material').textContent).toBe(
      '0 cases · 0 articles'
    );
    expect(screen.getByTestId('dashboard-observed-review').textContent).toBe(
      '0 events · 0 review items'
    );
    expect(screen.getByTestId('dashboard-last-observed').textContent).toContain('Never recorded');
    expect(screen.queryByText(/Failed to load cases/)).toBeNull();
    expect(screen.queryByTestId('dashboard-queue-item')).toBeNull();
    expect(apiMocks.getCases).toHaveBeenCalledTimes(1);
    expect(apiMocks.getMonitoringSummary).toHaveBeenCalledTimes(1);
  });
});
