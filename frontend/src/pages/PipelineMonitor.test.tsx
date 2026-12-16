import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import PipelineMonitor from './PipelineMonitor';
import type {
  PipelineStatus,
  RunHistoryItem,
  StageAttemptSummary,
} from '../types/backend-models';

const apiMocks = vi.hoisted(() => ({
  getPipelineStatus: vi.fn(),
}));

vi.mock('../services/api', () => apiMocks);

const run = (overrides: Partial<RunHistoryItem>): RunHistoryItem => ({
  id: 'run-x',
  stage: 'RETRIEVE',
  model: 'model-a',
  durationMs: 1000,
  status: 'success',
  fallbackCount: 0,
  parseFailureCount: 0,
  timestamp: '2026-03-19T10:00:00Z',
  message: null,
  ...overrides,
});

const summarise = (
  items: RunHistoryItem[],
  totals: Record<string, number> = {}
): StageAttemptSummary[] => {
  const byStage = new Map<string, RunHistoryItem[]>();
  for (const item of items) {
    byStage.set(item.stage, [...(byStage.get(item.stage) ?? []), item]);
  }
  return Array.from(byStage.entries()).map(([stage, runs]) => ({
    stage: stage as StageAttemptSummary['stage'],
    attemptsTotal: totals[stage] ?? runs.length,
    latest: runs[runs.length - 1],
    latestDeterminable: true,
    latestReason: null,
  }));
};

const countsFor = (items: RunHistoryItem[]) => ({
  total: items.length,
  success: items.filter((item) => item.status === 'success').length,
  error: items.filter((item) => item.status === 'error').length,
  running: items.filter((item) => item.status === 'running').length,
  pending: items.filter((item) => item.status === 'pending').length,
  skipped: items.filter((item) => item.status === 'skipped').length,
});

const statusPayload = (
  overrides: Partial<PipelineStatus> & { items?: RunHistoryItem[] } = {}
): PipelineStatus => {
  const items = overrides.items ?? overrides.page?.items ?? [];
  const total = overrides.page?.total ?? items.length;
  return {
    caseId: 'case-1',
    observedAt: '2026-03-19T10:00:00Z',
    pointer: {
      currentStage: 'INVESTIGATE',
      status: 'investigating',
      updatedAt: '2026-03-19T09:59:00Z',
      generatingRunId: null,
      reportPublishedAt: null,
    },
    counts: overrides.counts ?? countsFor(items),
    stages: overrides.stages ?? summarise(items, {}),
    duration: overrides.duration ?? {
      knownCount: items.filter((item) => item.durationMs !== null).length,
      totalMs: 1000,
      averageMs: 1000,
    },
    observed: overrides.observed ?? {
      latestStartedAt: items[items.length - 1]?.timestamp ?? null,
    },
    ...overrides,
    // Explicitly re-apply page because the spread above would restore the
    // caller's placeholder items array.
    page: {
      items,
      total,
      limit: overrides.page?.limit ?? 25,
      offset: overrides.page?.offset ?? 0,
      hasMore: overrides.page?.hasMore ?? false,
    },
  } as PipelineStatus;
};

function renderPipeline(path = '/cases/case-1/pipeline') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/cases/:id/pipeline" element={<PipelineMonitor />} />
          <Route path="/nowhere" element={<PipelineMonitor />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const setVisibility = (value: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
};

describe('PipelineMonitor truthful states', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('never renders fabricated log lines for an empty run history', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(statusPayload({ items: [] }));
    renderPipeline();

    expect(await screen.findByText(/No stage attempts are recorded/i)).toBeDefined();
    expect(screen.getByText(/not a log or event stream/i)).toBeDefined();

    expect(screen.queryByText(/Found 47 articles/i)).toBeNull();
    expect(screen.queryByText(/Starting retrieval phase/i)).toBeNull();
    expect(screen.queryByText(/Timeout during fact check/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Errors' })).toBeNull();

    // The log stream is explicitly unavailable, never a faked real-time feed.
    expect(
      screen.getByText(/saved stage attempts, not a log or event stream/i)
    ).toBeDefined();
    expect(screen.getByText('Unavailable')).toBeDefined();

    // Recorded stage pointer still shown; no invented total-stage telemetry.
    expect(screen.getByText(/INVESTIGATE — last recorded case stage/)).toBeDefined();
    expect(screen.queryByText('Total Stages')).toBeNull();
    expect(screen.queryByText('Real-time pipeline execution monitoring')).toBeNull();
  });

  it('uses the server whole-case average and never re-derives it from the page', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [run({ id: 'r1', durationMs: 0 })],
        page: { items: [], total: 400, limit: 25, offset: 0, hasMore: true } as never,
        duration: { knownCount: 390, totalMs: 1_950_000, averageMs: 5000 },
      })
    );
    renderPipeline();

    expect(await screen.findByText('Avg Recorded Duration')).toBeDefined();
    expect(screen.getByText('5.00s')).toBeDefined();
    expect(screen.queryByText(/NaN|Infinity/)).toBeNull();
  });


  it('surfaces a read error with retry instead of ignoring it or falling back to BOOTSTRAP', async () => {
    apiMocks.getPipelineStatus.mockRejectedValueOnce(new Error('pipeline down'));
    renderPipeline();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('pipeline down');
    expect(screen.queryByText(/BOOTSTRAP/)).toBeNull();

    apiMocks.getPipelineStatus.mockResolvedValueOnce(
      statusPayload({ items: [run({ stage: 'TRIAGE' })] })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect((await screen.findAllByText('TRIAGE')).length).toBeGreaterThan(0);
    expect(screen.getByText(/INVESTIGATE — last recorded case stage/)).toBeDefined();
    expect(apiMocks.getPipelineStatus).toHaveBeenCalledTimes(2);
  });

  it('publishes no numeric metrics while the read is unavailable', async () => {
    apiMocks.getPipelineStatus.mockRejectedValueOnce(new Error('store unavailable'));
    renderPipeline();

    await screen.findByRole('alert');

    // With no usable read, no metric tile is rendered at all -- a numeric 0 or
    // a guessed total would be a claim the reader cannot support.
    expect(screen.queryByText('Recorded Attempts')).toBeNull();
    expect(screen.queryByText('Avg Recorded Duration')).toBeNull();
    expect(screen.queryByText('Unrecorded')).toBeNull();
    expect(screen.getByText(/Failed to load case pipeline state/i)).toBeDefined();

    apiMocks.getPipelineStatus.mockResolvedValueOnce(statusPayload({ items: [] }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    const metricValue = (label: string) => {
      const labelEl = Array.from(
        document.querySelectorAll('.pipeline-monitor-metric-label')
      ).find((element) => element.textContent === label);
      return labelEl?.parentElement?.querySelector('.pipeline-monitor-metric-value')
        ?.textContent;
    };
    expect(metricValue('Recorded Attempts')).toBe('0');
    expect((await screen.findAllByText('Unrecorded')).length).toBeGreaterThan(0);
  });

  it('never renders NaN or Infinity and shows "Not recorded" when no durations were recorded', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [run({ durationMs: null })],
        duration: { knownCount: 0, totalMs: 0, averageMs: null },
      })
    );
    const missing = renderPipeline();
    const missingLabel = await screen.findByText('Avg Recorded Duration');
    expect(missingLabel.parentElement?.textContent).toContain('Not recorded');
    missing.unmount();

    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [
          run({ id: 'a', durationMs: Number.NaN }),
          run({ id: 'b', durationMs: Number.POSITIVE_INFINITY }),
          run({ id: 'c', durationMs: Number.NEGATIVE_INFINITY }),
          run({ id: 'd', durationMs: -10 }),
          run({ id: 'e', durationMs: 0 }),
        ],
        duration: { knownCount: 1, totalMs: 0, averageMs: 0 },
      })
    );
    renderPipeline();

    expect(await screen.findByText('Avg Recorded Duration')).toBeDefined();
    expect(screen.getAllByText(/Invalid duration/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('0.00s').length).toBeGreaterThan(0);
    expect(screen.queryByText(/NaN|Infinity/)).toBeNull();
  });

  it('disables refresh and loads nothing when the route has no case id', async () => {
    renderPipeline('/nowhere');

    const refresh = screen.getByRole('button', { name: 'Refresh' });
    expect((refresh as HTMLButtonElement).disabled).toBe(true);
    expect(apiMocks.getPipelineStatus).not.toHaveBeenCalled();
  });

  it('renders recorded attempt state apart from the configured workflow order and labels provenance', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [
          run({ id: 'r1', stage: 'TRIAGE', status: 'error', message: 'provider timeout' }),
        ],
        observed: { latestStartedAt: '2026-03-19T10:00:00Z' },
      })
    );
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');

    // The saved attempt is rendered as recorded state, not inferred from config.
    const attempt = document.querySelector('[data-attempt-id="r1"]');
    expect(attempt?.textContent).toContain('TRIAGE');
    expect(attempt?.textContent).toContain('Error');
    expect(attempt?.textContent).toContain('provider timeout');
    expect(screen.getByText('Recorded Attempts')).toBeDefined();
    expect(document.querySelector('[data-stage="TRIAGE"]')?.getAttribute('data-outcome')).toBe(
      'error'
    );
    expect(document.querySelector('[data-stage="RETRIEVE"]')?.getAttribute('data-outcome')).toBe(
      'unrecorded'
    );

    // Client fetch time and server observation time are labelled distinctly.
    const fetched = screen.getByTestId('pipeline-last-fetched');
    const observed = screen.getByTestId('pipeline-last-observed');
    const observedAt = screen.getByTestId('pipeline-observed-at');
    expect(fetched.textContent).toContain('Last fetched');
    expect(fetched.textContent).toContain('client request time');
    expect(observed.textContent).toContain('Last observed');
    expect(observed.textContent).toContain(
      new Date('2026-03-19T10:00:00Z').toLocaleString()
    );
    expect(observedAt.textContent).toContain('server read');
    expect(fetched).not.toBe(observed);
  });

  it('shows only recorded pipeline state and marks the log stream unavailable', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({ items: [run({ id: 'rec-1', stage: 'REPORT' })] })
    );
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');

    // The API's log-stream gap is stated directly, and the recorded attempt is
    // still shown as recorded state.
    expect(
      screen.getByText(/saved stage attempts, not a log or event stream/i)
    ).toBeDefined();
    expect(screen.getByText('Unavailable')).toBeDefined();
    const attempt = document.querySelector('[data-attempt-id="rec-1"]');
    expect(attempt?.textContent).toContain('REPORT');
    expect(attempt?.textContent).toContain('Succeeded');
    expect(screen.getByText('Recorded Attempts')).toBeDefined();
    expect(document.querySelector('[data-stage="REPORT"]')?.getAttribute('data-outcome')).toBe(
      'success'
    );
  });

  it('renders pipeline-unrecorded distinctly from an empty attempt list', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [],
        pointer: {
          currentStage: null,
          status: 'discovering',
          updatedAt: null,
          generatingRunId: null,
          reportPublishedAt: null,
        },
      })
    );
    const unrecordedView = renderPipeline();

    await screen.findByText(/No pipeline stage is recorded for this case/i);

    const unrecorded = unrecordedView.container.querySelector(
      '[data-state="pipeline-unrecorded"]'
    );
    expect(unrecorded).not.toBeNull();
    expect(unrecorded?.textContent).toContain('absent record');
    expect(
      unrecordedView.container.querySelector('[data-state="pipeline-attempts-empty"]')
    ).toBeNull();
    expect(screen.queryByText(/No stage attempts are recorded/i)).toBeNull();
    unrecordedView.unmount();

    // A recorded stage with no saved attempts is data, not an absent pipeline.
    apiMocks.getPipelineStatus.mockResolvedValue(statusPayload({ items: [] }));
    const emptyView = renderPipeline();

    await screen.findByText(/No stage attempts are recorded/i);

    const empty = emptyView.container.querySelector('[data-state="pipeline-attempts-empty"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain('empty attempt list, not a missing record');
    expect(emptyView.container.querySelector('[data-state="pipeline-unrecorded"]')).toBeNull();
  });

  it('shows a stale banner when data is retained after a failed refresh', async () => {
    apiMocks.getPipelineStatus
      .mockResolvedValueOnce(statusPayload({ items: [run({})] }))
      .mockRejectedValueOnce(new Error('refresh failed'));
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    const stale = await screen.findByTestId('pipeline-stale');
    expect(stale.textContent).toContain('last successful observation');
    expect(stale.textContent).toContain('not a fresh read');
  });

  it('keeps the last attempt per stage while paging; totals are whole-case', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [run({ id: 'page-1', stage: 'REPORT' })],
        page: { items: [], total: 400, limit: 25, offset: 0, hasMore: true } as never,
        counts: {
          total: 400,
          success: 380,
          error: 20,
          running: 0,
          pending: 0,
          skipped: 0,
        },
        stages: [
          {
            stage: 'RETRIEVE',
            attemptsTotal: 380,
            latest: run({ id: 'retrieve-last', stage: 'RETRIEVE' }),
            latestDeterminable: true,
            latestReason: null,
          },
          {
            stage: 'REPORT',
            attemptsTotal: 20,
            latest: run({ id: 'report-last', stage: 'REPORT', status: 'error' }),
            latestDeterminable: true,
            latestReason: null,
          },
        ],
      })
    );
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');

    const metricValue = (label: string) => {
      const labelEl = Array.from(
        document.querySelectorAll('.pipeline-monitor-metric-label')
      ).find((element) => element.textContent === label);
      return labelEl?.parentElement?.querySelector('.pipeline-monitor-metric-value')
        ?.textContent;
    };
    expect(metricValue('Recorded Attempts')).toBe('400');
    expect(metricValue('Distinct Stages Recorded')).toBe('2');
    expect(metricValue('Succeeded')).toBe('380');
    expect(metricValue('Errors')).toBe('20');
    // RETRIEVE's last attempt is not on this page but is still shown.
    expect(document.querySelector('[data-stage="RETRIEVE"]')?.getAttribute('data-outcome')).toBe(
      'success'
    );
    expect(document.querySelector('[data-stage="REPORT"]')?.getAttribute('data-outcome')).toBe(
      'error'
    );
    expect(screen.getByTestId('pipeline-attempt-range').textContent).toContain('1–1 of 400');
  });

  it('requests the explicit older page offset and never marks an undeterminable stage', async () => {
    apiMocks.getPipelineStatus.mockImplementation(
      async (_id: string, query: { limit: number; offset: number }) =>
        statusPayload({
          items: [run({ id: `page-${query.offset}`, stage: 'TRIAGE' })],
          page: {
            items: [],
            total: 60,
            limit: query.limit,
            offset: query.offset,
            hasMore: query.offset + query.limit < 60,
          } as never,
          stages: [
            {
              stage: 'INVESTIGATE',
              attemptsTotal: 30,
              latest: run({ id: 'undeterminable', stage: 'INVESTIGATE' }),
              latestDeterminable: false,
              latestReason: 'conflicting_tie',
            },
          ],
        })
    );
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');
    fireEvent.click(screen.getByRole('button', { name: 'Older' }));

    await waitFor(() =>
      expect(apiMocks.getPipelineStatus).toHaveBeenLastCalledWith(
        'case-1',
        { limit: 25, offset: 25 }
      )
    );
    await waitFor(() =>
      expect(
        document.querySelector('[data-stage="INVESTIGATE"]')?.getAttribute('data-outcome')
      ).toBe('unrecorded')
    );
  });

  it('stops polling while the tab is hidden and resumes when visible again', async () => {
    vi.useFakeTimers();
    apiMocks.getPipelineStatus.mockResolvedValue(statusPayload({ items: [run({})] }));

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/cases/case-1/pipeline']}>
          <Routes>
            <Route path="/cases/:id/pipeline" element={<PipelineMonitor />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(apiMocks.getPipelineStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(16000);
    });
    const pollsWhileVisible = apiMocks.getPipelineStatus.mock.calls.length;
    expect(pollsWhileVisible).toBeGreaterThan(1);

    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(apiMocks.getPipelineStatus).toHaveBeenCalledTimes(pollsWhileVisible);

    setVisibility('visible');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(apiMocks.getPipelineStatus.mock.calls.length).toBeGreaterThan(pollsWhileVisible);
  });
});

// ---------------------------------------------------------------------------
// A04 — recorded attempt list: distinct statuses, messages as details, exact
// time, and a single (not repeated) configured-vs-recorded caveat.
// ---------------------------------------------------------------------------

describe('PipelineMonitor recorded attempt details', () => {
  it('renders every recorded status distinctly and never as a bare error', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [
          run({ id: 'a', status: 'pending' }),
          run({ id: 'b', status: 'skipped' }),
          run({ id: 'c', status: 'running' }),
          run({ id: 'd', status: 'success' }),
          run({ id: 'e', status: 'error' }),
        ],
      })
    );
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');

    const kinds = Array.from(document.querySelectorAll('[data-attempt-status]')).map(
      (element) => element.getAttribute('data-attempt-status')
    );
    expect(kinds).toEqual(['pending', 'skipped', 'running', 'success', 'error']);
    for (const label of ['Pending', 'Skipped', 'Running', 'Succeeded', 'Error']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
  });

  it('shows a recorded message as a detail line, not as the status', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [run({ id: 'msg', status: 'error', message: 'provider timeout' })],
      })
    );
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');

    const item = document.querySelector('[data-attempt-id="msg"]');
    const status = item?.querySelector('[data-attempt-status]');
    expect(status?.textContent).toBe('Error');
    expect(status?.textContent).not.toContain('provider timeout');
    expect(item?.querySelector('[data-attempt-message]')?.textContent).toContain(
      'provider timeout'
    );
  });

  it('renders exact machine time with readable local time for each attempt', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({ items: [run({ id: 'time', timestamp: '2026-03-19T10:00:00Z' })] })
    );
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');

    const time = document.querySelector('[data-attempt-id="time"] time');
    expect(time?.getAttribute('datetime')).toBe('2026-03-19T10:00:00.000Z');
    expect(time?.textContent).toContain(new Date('2026-03-19T10:00:00Z').toLocaleString());
  });

  it('labels an invalid legacy timestamp instead of crashing', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [run({ id: 'legacy', timestamp: '19/03/2026 10:00' })],
      })
    );
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');

    const item = document.querySelector('[data-attempt-id="legacy"]');
    expect(item?.textContent).toContain('Invalid recorded time');
    expect(item?.textContent).not.toContain('Invalid Date');
  });
});
