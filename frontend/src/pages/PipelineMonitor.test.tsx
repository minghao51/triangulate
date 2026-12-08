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

    // Recorded stage pointer still shown; no invented total-stage telemetry.
    expect(screen.getByText(/INVESTIGATE — last recorded case stage/)).toBeDefined();
    expect(screen.queryByText('Total Stages')).toBeNull();
    expect(screen.queryByText('Real-time pipeline execution monitoring')).toBeNull();
  });

  it('reports unavailable log stream instead of a fake real-time claim', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(statusPayload({ items: [run({})] }));
    renderPipeline();

    expect(await screen.findByText(/saved stage attempts, not a log or event stream/i)).toBeDefined();
    expect(screen.getByText('Unavailable')).toBeDefined();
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

  it('shows "Not recorded" when no durations were recorded', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [run({ durationMs: null })],
        duration: { knownCount: 0, totalMs: 0, averageMs: null },
      })
    );
    renderPipeline();

    const label = await screen.findByText('Avg Recorded Duration');
    expect(label.parentElement?.textContent).toContain('Not recorded');
  });

  it('surfaces a read error with retry instead of ignoring it', async () => {
    apiMocks.getPipelineStatus.mockRejectedValueOnce(new Error('pipeline down'));
    renderPipeline();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('pipeline down');

    apiMocks.getPipelineStatus.mockResolvedValueOnce(
      statusPayload({ items: [run({ stage: 'TRIAGE' })] })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect((await screen.findAllByText('TRIAGE')).length).toBeGreaterThan(0);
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

  it('never renders NaN or Infinity for non-finite or negative durations', async () => {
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

  it('labels configured workflow order apart from recorded attempts', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(statusPayload({ items: [run({})] }));
    renderPipeline();

    await screen.findByText(/saved stage attempts, not a log or event stream/i);

    expect(screen.getAllByText(/configured/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/recorded/i).length).toBeGreaterThan(0);
    expect(screen.getByText('Recorded Stage Attempts')).toBeDefined();
    expect(screen.getByText('Recorded Attempts')).toBeDefined();
  });

  it('claims no capability the read API does not provide', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(statusPayload({ items: [] }));
    renderPipeline();

    await screen.findByText(/No stage attempts are recorded/i);

    expect(screen.queryByText(/Real-time/i)).toBeNull();
    expect(screen.queryByText('Alerts')).toBeNull();
    expect(screen.queryByText(/Notifications/i)).toBeNull();
    expect(screen.queryByText(/RBAC|role-based/i)).toBeNull();
    expect(screen.queryByText(/WebSocket/i)).toBeNull();
    expect(screen.queryByText(/Scheduling/i)).toBeNull();
    expect(screen.queryByText(/Deploy/i)).toBeNull();
  });

  it('labels client fetch time and server observation time distinctly', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(
      statusPayload({
        items: [run({ timestamp: '2026-03-19T10:00:00Z' })],
        observed: { latestStartedAt: '2026-03-19T10:00:00Z' },
      })
    );
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');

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
    renderPipeline();

    await screen.findByText(/No pipeline stage is recorded for this case/i);

    const unrecorded = document.querySelector('[data-state="pipeline-unrecorded"]');
    expect(unrecorded).not.toBeNull();
    expect(unrecorded?.textContent).toContain('absent record');
    expect(document.querySelector('[data-state="pipeline-attempts-empty"]')).toBeNull();
    expect(screen.queryByText(/No stage attempts are recorded/i)).toBeNull();
  });

  it('marks an empty attempt list as data, not as an unrecorded pipeline', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(statusPayload({ items: [] }));
    renderPipeline();

    await screen.findByText(/No stage attempts are recorded/i);

    const empty = document.querySelector('[data-state="pipeline-attempts-empty"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain('empty attempt list, not a missing record');
    expect(document.querySelector('[data-state="pipeline-unrecorded"]')).toBeNull();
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

  it('surfaces a read error with retry and does not fall back to BOOTSTRAP', async () => {
    apiMocks.getPipelineStatus.mockRejectedValueOnce(new Error('case missing'));
    renderPipeline();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('case missing');
    expect(screen.queryByText(/BOOTSTRAP/)).toBeNull();

    apiMocks.getPipelineStatus.mockResolvedValueOnce(statusPayload({ items: [run({})] }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/INVESTIGATE — last recorded case stage/)).toBeDefined();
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

  it('states the configured-vs-recorded caveat once, not twice', async () => {
    apiMocks.getPipelineStatus.mockResolvedValue(statusPayload({ items: [run({})] }));
    renderPipeline();

    await screen.findByText('Recorded Stage Attempts');

    expect(
      screen.getAllByText(/configured workflow order, not evidence that a stage ran/i)
    ).toHaveLength(1);
  });
});
