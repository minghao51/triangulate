import React, { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { RunHistoryItem } from '../types/backend-models';
import { getPipelineStatus } from '../services/api';
import { pipelineStatusKey } from '../services/query-keys';
import { PipelineFlow } from '../components/data-visualization/PipelineFlow';
import Card, { CardHeader, CardTitle, CardBody } from '../components/design-system/Card';
import Button from '../components/design-system/Button';
import Badge from '../components/design-system/Badge';
import { useVisibleRefetchInterval } from '../components/design-system/reader-polling';
import RecordedTimeLabel from '../components/design-system/RecordedTimeLabel';
import {
  describeRecordedDuration,
  describeRunStatus,
} from '../components/design-system/recorded-values';
import './PipelineMonitor.css';

/**
 * Pipeline monitor.
 *
 * One bounded `pipeline-status` read carries the case pointer, one explicit page
 * of recorded stage attempts, whole-case aggregates and one honest last-attempt
 * summary per stage. It is read-only: the route never builds a case detail,
 * reads a Markdown report, starts a model or writes anything. The read API
 * exposes no live log/event stream, so this page never renders a synthetic log
 * timeline or claims "real-time" execution.
 */

const STAGE_PAGE_SIZE = 25;

const isValidDuration = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isFinite(value) && value >= 0;

const formatAverage = (value: number | null | undefined): string => {
  if (!isValidDuration(value)) return 'Not recorded';
  return `${(value / 1000).toFixed(2)}s`;
};

const statusColor = (status: RunHistoryItem['status']): string => {
  switch (status) {
    case 'success': return 'var(--status-success)';
    case 'error': return 'var(--status-danger)';
    case 'running': return 'var(--accent-primary)';
    default: return 'var(--text-tertiary)';
  }
};

const PipelineMonitor: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const [autoRefresh, setAutoRefresh] = useState(true);
  // Page state is scoped to the case: a case change derives page 1 without an
  // extra request, and a shrunk total clamps the page back into range.
  const [pageState, setPageState] = useState({ caseId: id, page: 0 });
  const requestedPage = pageState.caseId === id ? pageState.page : 0;
  const offset = requestedPage * STAGE_PAGE_SIZE;

  // One 5 s budget, cancelled while the tab is hidden and switched off entirely
  // when the operator unchecks polling.
  const pollInterval = useVisibleRefetchInterval(5000, autoRefresh);

  const {
    data,
    isLoading,
    error,
    refetch,
    isFetching,
    dataUpdatedAt,
  } = useQuery({
    queryKey: pipelineStatusKey(id ?? '', { limit: STAGE_PAGE_SIZE, offset }),
    queryFn: () => getPipelineStatus(id!, { limit: STAGE_PAGE_SIZE, offset }),
    enabled: !!id,
    refetchInterval: pollInterval,
  });

  // A read is only "available" when it returned data and the latest attempt did
  // not fail. Data retained after a failed poll is stale, never current.
  const available = data !== undefined && !error;
  const stale = data !== undefined && (error !== undefined || pollInterval === false);
  const unknownValue = '—';

  const pointer = data?.pointer;
  const currentStage = pointer?.currentStage ?? null;
  const recordedRuns = data?.page.items ?? [];
  const totalAttempts = data?.counts.total ?? null;
  const knownTotal = totalAttempts ?? null;
  const pageCount =
    knownTotal === null ? null : Math.max(1, Math.ceil(knownTotal / STAGE_PAGE_SIZE));
  const safePage =
    pageCount === null ? requestedPage : Math.min(requestedPage, pageCount - 1);
  const shownFrom = safePage * STAGE_PAGE_SIZE;

  if (safePage !== requestedPage && id) {
    setPageState({ caseId: id, page: safePage });
  }

  const goToPage = (page: number) =>
    setPageState({ caseId: id, page: Math.max(0, page) });

  // "Last fetched" is the client's own request time. "Last observed" is the
  // newest attempt timestamp the server recorded, independent of this page.
  const lastFetched =
    Number.isFinite(dataUpdatedAt) && dataUpdatedAt > 0
      ? new Date(dataUpdatedAt).toLocaleTimeString()
      : '—';
  const observedAt = data?.observed.latestStartedAt
    ? new Date(data.observed.latestStartedAt)
    : null;
  const lastObserved = !available
    ? unknownValue
    : observedAt && Number.isFinite(observedAt.getTime())
      ? observedAt.toLocaleString()
      : 'Never recorded';

  return (
    <div className="pipeline-monitor">
      <div className="pipeline-monitor-header">
        <div>
          <h1>Pipeline Monitor</h1>
          <p className="pipeline-monitor-subtitle">
            Recorded case stage and saved stage attempts. Polls the read API; it does not stream
            live execution.
          </p>
        </div>
        <div className="pipeline-monitor-controls">
          <Button
            variant="secondary"
            disabled={!id}
            title={!id ? 'No case ID in the route' : undefined}
            onClick={() => { void refetch(); }}
            loading={isFetching}
          >
            Refresh
          </Button>
          <label className="pipeline-monitor-toggle">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(event) => setAutoRefresh(event.target.checked)}
            />
            <span>Poll saved data (5s)</span>
          </label>
        </div>
      </div>

      <p className="pipeline-monitor-subtitle">
        <span data-testid="pipeline-last-fetched">
          <strong>Last fetched</strong> {lastFetched} (client request time)
        </span>
        {' · '}
        <span data-testid="pipeline-last-observed">
          <strong>Last observed</strong> {lastObserved} (newest timestamp saved on an attempt)
        </span>
        {data?.observedAt ? (
          <>
            {' · '}
            <span data-testid="pipeline-observed-at">
              <strong>Observation</strong> {new Date(data.observedAt).toLocaleString()} (server read)
            </span>
          </>
        ) : null}
      </p>

      {stale ? (
        <p
          className="pipeline-monitor-subtitle"
          role="status"
          data-testid="pipeline-stale"
        >
          Showing the last successful observation. Polling is paused or the latest refresh failed,
          so this is not a fresh read.
        </p>
      ) : null}

      {!id ? (
        <Card>
          <CardBody>
            <div className="pipeline-monitor-state" role="alert">
              No case ID in the route. Open
              <code> /cases/&lt;case-id&gt;/pipeline</code> to view recorded pipeline state.
            </div>
          </CardBody>
        </Card>
      ) : isLoading ? (
        <Card>
          <CardBody>
            <div className="pipeline-monitor-state" role="status">Loading recorded pipeline state…</div>
          </CardBody>
        </Card>
      ) : error && data === undefined ? (
        <Card>
          <CardBody>
            <div className="pipeline-monitor-state pipeline-monitor-state--error" role="alert">
              <p>
                Failed to load case pipeline state
                {error instanceof Error && error.message ? `: ${error.message}` : '.'}
              </p>
              <Button variant="secondary" onClick={() => refetch()}>Retry</Button>
            </div>
          </CardBody>
        </Card>
      ) : !currentStage ? (
        <Card>
          <CardBody>
            <div
              className="pipeline-monitor-state"
              role="alert"
              data-state="pipeline-unrecorded"
            >
              <Badge variant="warning" size="sm">Not recorded</Badge>
              <p>
                No pipeline stage is recorded for this case. Nothing is assumed about its
                progress — this is an absent record, not an empty attempt list.
              </p>
            </div>
          </CardBody>
        </Card>
      ) : (
        <>
          <PipelineFlow
            currentStage={currentStage}
            runHistory={recordedRuns}
            stageSummaries={data?.stages ?? []}
          />

          <div className="pipeline-monitor-metrics">
            <Card padding="sm">
              <CardBody>
                <div className="pipeline-monitor-metric-label">Recorded Attempts</div>
                <div className="pipeline-monitor-metric-value">
                  {available ? totalAttempts : unknownValue}
                </div>
              </CardBody>
            </Card>
            <Card padding="sm">
              <CardBody>
                <div className="pipeline-monitor-metric-label">Distinct Stages Recorded</div>
                <div className="pipeline-monitor-metric-value">
                  {available ? data?.stages.length : unknownValue}
                </div>
              </CardBody>
            </Card>
            <Card padding="sm">
              <CardBody>
                <div className="pipeline-monitor-metric-label">Succeeded</div>
                <div className="pipeline-monitor-metric-value pipeline-monitor-metric-value--success">
                  {available ? data?.counts.success : unknownValue}
                </div>
              </CardBody>
            </Card>
            <Card padding="sm">
              <CardBody>
                <div className="pipeline-monitor-metric-label">Errors</div>
                <div className="pipeline-monitor-metric-value pipeline-monitor-metric-value--error">
                  {available ? data?.counts.error : unknownValue}
                </div>
              </CardBody>
            </Card>
            <Card padding="sm">
              <CardBody>
                <div className="pipeline-monitor-metric-label">Avg Recorded Duration</div>
                <div className="pipeline-monitor-metric-value pipeline-monitor-metric-value--text">
                  {available
                    ? formatAverage(data?.duration.averageMs)
                    : unknownValue}
                </div>
              </CardBody>
            </Card>
          </div>

          <div className="pipeline-monitor-panels">
            <Card>
              <CardHeader>
                <CardTitle>Log Stream</CardTitle>
              </CardHeader>
              <CardBody>
                <div className="pipeline-monitor-state pipeline-monitor-state--unavailable" role="status">
                  <Badge variant="neutral" size="sm">Unavailable</Badge>
                  <p>
                    The read API returns saved stage attempts, not a log or event stream, so no log
                    lines, log levels or live tail are shown here.
                  </p>
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Recorded Stage Attempts</CardTitle>
              </CardHeader>
              <CardBody>
                {error && data === undefined ? (
                  <div className="pipeline-monitor-state pipeline-monitor-state--error">
                    Saved stage attempts are unavailable, so no attempt list is shown.
                  </div>
                ) : totalAttempts === 0 ? (
                  <div
                    className="pipeline-monitor-state"
                    role="status"
                    data-state="pipeline-attempts-empty"
                  >
                    No stage attempts are recorded for this case yet. The recorded case stage is
                    shown above; this panel is an empty attempt list, not a missing record.
                  </div>
                ) : (
                  <>
                    <ul className="pipeline-monitor-runs">
                      {recordedRuns.map((run) => {
                        const status = describeRunStatus(run.status);
                        const duration = describeRecordedDuration(run.durationMs);

                        return (
                          <li key={run.id} className="pipeline-monitor-run" data-attempt-id={run.id}>
                            <span
                              className="pipeline-monitor-run-dot"
                              style={{ backgroundColor: statusColor(run.status) }}
                              aria-hidden="true"
                            />
                            <span className="pipeline-monitor-run-main">
                              <span className="pipeline-monitor-run-stage">{run.stage}</span>
                              <span className="pipeline-monitor-run-model">
                                {run.model || 'Model not recorded'}
                              </span>
                              {run.message ? (
                                <span className="pipeline-monitor-run-message" data-attempt-message>
                                  <span className="pipeline-monitor-run-message-label">Detail</span>
                                  {run.message}
                                </span>
                              ) : null}
                              <RecordedTimeLabel
                                className="pipeline-monitor-run-time"
                                value={run.timestamp}
                              />
                            </span>
                            <span className="pipeline-monitor-run-side">
                              <span
                                className="pipeline-monitor-run-duration"
                                data-attempt-duration-kind={duration.kind}
                              >
                                {duration.text}
                              </span>
                              <span
                                className={`pipeline-monitor-run-status pipeline-monitor-run-status--${status.kind}`}
                                data-attempt-status={status.kind}
                              >
                                {status.label}
                              </span>
                              {run.fallbackCount > 0 ? (
                                <span className="pipeline-monitor-run-fallback">
                                  {run.fallbackCount} fallback
                                </span>
                              ) : null}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    {totalAttempts !== null && totalAttempts > 0 ? (
                      <div
                        className="pipeline-monitor-pager"
                        data-testid="pipeline-attempt-pager"
                      >
                        <span data-testid="pipeline-attempt-range">
                          {shownFrom + 1}–{shownFrom + recordedRuns.length} of {totalAttempts}
                        </span>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={shownFrom <= 0}
                          onClick={() => goToPage(safePage - 1)}
                        >
                          Newer
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!data?.page.hasMore}
                          onClick={() => goToPage(safePage + 1)}
                        >
                          Older
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </CardBody>
            </Card>
          </div>
        </>
      )}
    </div>
  );
};

export default PipelineMonitor;
