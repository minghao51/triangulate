import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getInvestigationRuns, getRunHistoryForCase } from '../../services/api';
import { isNotFound } from '../../services/api-error';
import { investigationRunsKey } from '../../services/query-keys';
import { buildReportUrl } from '../../services/deep-links';
import ReaderState from '../../components/design-system/ReaderState';
import RecordedTimeLabel from '../../components/design-system/RecordedTimeLabel';
import {
  describeRecordedDuration,
  describeRunStatus,
} from '../../components/design-system/recorded-values';
import { Activity, Code2, AlertCircle, Clock, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import type { InvestigationRun, RunHistoryItem } from '../../types/backend-models';
import './RunHistoryTab.css';

interface RunHistoryTabProps {
  caseId: string;
  refreshToken?: number;
}

/**
 * How many older grouped runs one page of the identifier legend shows. The
 * reader pages through the existing `limit`/`offset` query on
 * `GET /api/cases/{id}/investigation-runs`; it never grows the response.
 */
const GROUPED_RUN_PAGE_SIZE = 25;

function shortId(value: string): string {
    return value.length > 14 ? `${value.slice(0, 10)}…` : value;
}

/**
 * Grouped-run status wording. A grouped run reports its own invocation status;
 * it is not a stage attempt status and it never attributes a change to anyone.
 */
function groupedStatusLabel(status: string): string {
    switch (status) {
        case 'running':
            return 'Running';
        case 'succeeded':
            return 'Succeeded';
        case 'paused':
            return 'Paused — manual gate';
        case 'failed':
            return 'Failed';
        case 'interrupted':
            return 'Interrupted';
        default:
            return status;
    }
}

/**
 * Deterministic sequence ordering.
 *
 * The API pages newest sequence first, but the reader never relies on array
 * position: rows are ordered by their recorded `sequence`. A row without a
 * usable sequence keeps its relative position instead of being assigned one.
 */
function orderBySequence(runs: InvestigationRun[]): InvestigationRun[] {
    return runs
        .map((run, index) => ({ run, index }))
        .sort((a, b) => {
            const left = a.run.sequence;
            const right = b.run.sequence;
            const leftOk = Number.isFinite(left);
            const rightOk = Number.isFinite(right);
            if (leftOk && rightOk && left !== right) return right - left;
            // Unorderable rows keep their relative order rather than a guess.
            return a.index - b.index;
        })
        .map((entry) => entry.run);
}

interface GroupedPageState {
    caseId: string;
    page: number;
}

/**
 * Run-history reader.
 *
 * The table is stage-oriented: every row is one recorded stage attempt and its
 * `case_stage_runs` ID (the same value `Event.case_run_id` points at). Grouped
 * `InvestigationRun` IDs are listed separately and labelled as grouped-run IDs,
 * so the two identifier kinds are never conflated. A run reference is an
 * observer/recording reference only — it never names an actor or a cause.
 *
 * The read API exposes no explicit stage-attempt↔grouped-run association, so
 * this reader never pairs them by list position or by timestamp.
 *
 * Keyed by case with the existing `['run-history', caseId]` shape, so the
 * pipeline monitor and this table never hold two caches for the same run list.
 * The grouped-run page keeps its own key including the page inputs, so two
 * pages of the same case never share one cache entry.
 */
const RunHistoryTab: React.FC<RunHistoryTabProps> = ({ caseId, refreshToken = 0 }) => {
    const { data, isLoading, error, refetch, dataUpdatedAt } = useQuery({
        queryKey: ['run-history', caseId],
        queryFn: () => getRunHistoryForCase(caseId),
        enabled: Boolean(caseId),
    });

    // Page state is scoped to the case: a case change derives page 1 without an
    // extra request, and a shrunk total clamps the page back into range.
    const [pageState, setPageState] = useState<GroupedPageState>({ caseId, page: 0 });
    const requestedPage = pageState.caseId === caseId ? pageState.page : 0;
    const groupedOffset = requestedPage * GROUPED_RUN_PAGE_SIZE;

    const {
        data: groupedData,
        isLoading: groupedLoading,
        isFetching: groupedFetching,
        error: groupedError,
        refetch: refetchGrouped,
    } = useQuery({
        queryKey: investigationRunsKey(caseId, { limit: GROUPED_RUN_PAGE_SIZE, offset: groupedOffset }),
        queryFn: () =>
            getInvestigationRuns(caseId, { limit: GROUPED_RUN_PAGE_SIZE, offset: groupedOffset }),
        enabled: Boolean(caseId),
        retry: false,
    });

    const lastRefreshToken = useRef(refreshToken);
    useEffect(() => {
        if (lastRefreshToken.current === refreshToken) return;
        lastRefreshToken.current = refreshToken;
        void refetch();
        void refetchGrouped();
    }, [refreshToken, refetch, refetchGrouped]);

    const runs: RunHistoryItem[] = data ?? [];
    const groupedRuns = orderBySequence(groupedData?.items ?? []);
    // A page count is only known once a page of this exact query has arrived.
    // Inferring it from "no data yet" would reset a page the operator just
    // asked for, so the page is only clamped against a recorded total.
    const knownTotal = groupedData?.total ?? null;
    const groupedPageCount =
        knownTotal === null ? null : Math.max(1, Math.ceil(knownTotal / GROUPED_RUN_PAGE_SIZE));
    const safePage =
        groupedPageCount === null
            ? requestedPage
            : Math.min(requestedPage, groupedPageCount - 1);
    const groupedShownFrom = safePage * GROUPED_RUN_PAGE_SIZE;

    // Adjusting state during render (the documented "derived from data" case)
    // clamps the stored page as soon as the recorded total shrinks, so a later
    // growth of the total cannot resurrect a page the reader left behind.
    if (safePage !== requestedPage) {
        setPageState({ caseId, page: safePage });
    }

    const setPage = (page: number) => setPageState({ caseId, page: Math.max(0, page) });

    const lastFetched = dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString() : null;
    const groupedTotal = knownTotal ?? groupedRuns.length;
    const groupedHasMore =
        groupedData?.hasMore ?? groupedShownFrom + groupedRuns.length < groupedTotal;

    const groupedSection = (
        <section className="history-grouped" aria-labelledby="grouped-runs-heading">
            <h4 id="grouped-runs-heading">Grouped investigation runs</h4>
            <p className="history-id-note">
                A <strong>grouped run ID</strong> identifies one investigation invocation; a
                <strong> stage attempt ID</strong> identifies one recorded pipeline step attempt.
                The read API does not expose an explicit association between the two, so this
                reader never pairs them by list position or timestamp. A run's published report
                artifacts open from the Report tab; a run without published artifacts shows an
                explicit no-report state there.
            </p>
            {groupedError ? (
                <div className="history-grouped-state" role="alert">
                    <AlertCircle size={14} />
                    <span>
                        Grouped runs could not be loaded.{' '}
                        {groupedError instanceof Error ? groupedError.message : ''}
                    </span>
                    <button
                        type="button"
                        className="history-grouped-retry"
                        onClick={() => {
                            void refetchGrouped();
                        }}
                    >
                        Retry grouped runs
                    </button>
                </div>
            ) : null}
            {!groupedError && groupedLoading ? (
                <p className="history-grouped-state" role="status" data-grouped-state="loading">
                    Loading grouped investigation runs…
                </p>
            ) : null}
            {!groupedError && !groupedLoading && groupedRuns.length === 0 ? (
                <p className="history-grouped-state" data-grouped-state="empty">
                    No grouped investigation runs have been recorded for this case.
                </p>
            ) : null}
            {groupedRuns.length > 0 ? (
                <ul className="history-grouped-list">
                    {groupedRuns.map((run) => {
                        const started = run.startedAt ? `Started ` : '';
                        return (
                            <li
                                className="history-grouped-run"
                                key={run.id}
                                data-id-kind="grouped-run"
                                data-grouped-sequence={run.sequence}
                            >
                                <span className="history-grouped-sequence">
                                    Grouped run <strong>#{run.sequence}</strong>
                                </span>
                                <span className="history-grouped-id">
                                    Grouped run ID{' '}
                                    <code data-id-kind="grouped-run-id" title={run.id}>
                                        {shortId(run.id)}
                                    </code>
                                </span>
                                <span className="history-grouped-status">
                                    {groupedStatusLabel(run.status)}
                                </span>
                                <span className="history-grouped-time">
                                    {started}
                                    {run.startedAt ? (
                                        <RecordedTimeLabel
                                            className="history-grouped-time-value"
                                            value={run.startedAt}
                                        />
                                    ) : (
                                        'not recorded'
                                    )}
                                </span>
                                <Link
                                    className="history-grouped-report-link"
                                    to={buildReportUrl(caseId, { runId: run.id })}
                                    data-testid={`history-grouped-report-link-${run.id}`}
                                >
                                    View frozen report
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
            {groupedRuns.length > 0 ? (
                <div
                    className="history-grouped-pager"
                    role="group"
                    aria-label="Grouped runs pages"
                    data-testid="grouped-runs-pager"
                >
                    <button
                        type="button"
                        className="history-grouped-pager-button"
                        aria-label="Previous page of grouped runs"
                        disabled={safePage === 0}
                        onClick={() => setPage(safePage - 1)}
                    >
                        <ChevronLeft size={14} aria-hidden="true" />
                        Newer
                    </button>
                    <span className="history-grouped-page-count" role="status">
                        {`Showing grouped runs ${groupedShownFrom + 1}–${groupedShownFrom + groupedRuns.length} of ${groupedTotal}`}
                        {groupedPageCount === null
                            ? null
                            : ` (page ${safePage + 1} of ${groupedPageCount})`}
                    </span>
                    <button
                        type="button"
                        className="history-grouped-pager-button"
                        aria-label="Next page of grouped runs"
                        disabled={!groupedHasMore}
                        onClick={() => setPage(safePage + 1)}
                    >
                        Older
                        <ChevronRight size={14} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        className="history-grouped-pager-button"
                        aria-label="Refresh grouped runs"
                        aria-busy={groupedFetching || undefined}
                        onClick={() => {
                            void refetchGrouped();
                        }}
                    >
                        <RefreshCw size={14} aria-hidden="true" />
                        Refresh
                    </button>
                </div>
            ) : null}
        </section>
    );

    let stateBody: React.ReactNode;
    if (!caseId) {
        stateBody = (
            <ReaderState
                state="not-found"
                title="No case selected"
                description="Choose a case to view its pipeline run history."
            />
        );
    } else if (isLoading) {
        stateBody = <ReaderState state="loading" description="Fetching the pipeline run history for this case." />;
    } else if (error) {
        stateBody = isNotFound(error) ? (
            <ReaderState state="not-found" description="This case has no run history." />
        ) : (
            <ReaderState
                state="network-error"
                description="The run history could not be loaded."
                detail={error instanceof Error ? error.message : null}
                onRetry={() => {
                    void refetch();
                }}
                lastFetched={lastFetched}
            />
        );
    } else if (runs.length === 0) {
        stateBody = (
            <ReaderState
                state="empty"
                description="No pipeline runs have been recorded for this case yet."
                lastFetched={lastFetched}
            />
        );
    } else {
        stateBody = (
            <section className="history-stage-attempts" aria-labelledby="stage-attempts-heading">
                <h4 id="stage-attempts-heading">Stage attempts</h4>
                <p className="history-id-note">
                    One row per recorded stage attempt. Its <strong>stage attempt ID</strong> is
                    the recorded pipeline step attempt, never a grouped run ID.
                </p>
                {/* Narrow readers get a named, focusable scroll region with a
                    visible cue; wide readers see the whole table at once. */}
                <p className="history-scroll-cue" data-scroll-cue="stage-attempts">
                    Scroll this table sideways to see every column.
                </p>
                <div
                    className="history-table-container glass-panel"
                    role="region"
                    aria-label="Stage attempts table — scroll sideways for every column"
                    tabIndex={0}
                    data-scroll-region="stage-attempts"
                >
                    <table className="history-table">
                        <thead>
                            <tr>
                                <th>Stage</th>
                                <th>Stage attempt ID</th>
                                <th>Model / Engine</th>
                                <th>Duration</th>
                                <th>Fallbacks</th>
                                <th>Status / Detail</th>
                                <th>Time</th>
                            </tr>
                        </thead>
                        <tbody>
                            {runs.map(run => {
                                const status = describeRunStatus(run.status);
                                const duration = describeRecordedDuration(run.durationMs);

                                return (
                                    <tr key={run.id} className="history-row" data-id-kind="stage-attempt">
                                        <td>
                                            <span className="badge badge-neutral">{run.stage}</span>
                                        </td>
                                        <td>
                                            <code
                                                className="history-stage-id"
                                                data-id-kind="stage-attempt-id"
                                                title={run.id}
                                            >
                                                {shortId(run.id)}
                                            </code>
                                        </td>
                                        <td className="model-cell">
                                            <Code2 size={14} className="text-secondary" /> {run.model}
                                        </td>
                                        <td
                                            className="history-duration-cell"
                                            data-duration-for={run.id}
                                            data-duration-kind={duration.kind}
                                        >
                                            {duration.text}
                                        </td>
                                        <td>{run.fallbackCount}</td>
                                        <td>
                                            {/* The status is its own fact. A recorded message is
                                                shown beside it as a detail, never as the status. */}
                                            <span
                                                className={`history-status history-status--${status.kind}`}
                                                data-run-status={status.kind}
                                            >
                                                {status.kind === 'success' ? (
                                                    <Activity size={14} aria-hidden="true" />
                                                ) : status.kind === 'error' ? (
                                                    <AlertCircle size={14} aria-hidden="true" />
                                                ) : null}
                                                {status.label}
                                            </span>
                                            {status.kind === 'unknown' ? (
                                                <span
                                                    className="history-status-raw"
                                                    data-run-raw-status
                                                >
                                                    Recorded value: <code>{status.raw}</code>
                                                </span>
                                            ) : null}
                                            {run.message ? (
                                                <span
                                                    className="history-detail"
                                                    data-run-detail={run.id}
                                                    title={run.message}
                                                >
                                                    <span className="history-detail-label">Detail</span>
                                                    {run.message}
                                                </span>
                                            ) : null}
                                        </td>
                                        <td className="time-cell">
                                            <Clock size={12} className="text-tertiary" aria-hidden="true" />
                                            <RecordedTimeLabel value={run.timestamp} />
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </section>
        );
    }

    return (
        <div className="run-history-container p-base">
            <div className="history-header">
                <h3>Pipeline Execution History</h3>
                <p className="subtitle">Audit log of recorded stage attempts, model interventions, and parse fallbacks.</p>
            </div>

            {caseId ? groupedSection : null}

            {stateBody}
        </div>
    );
};

export default RunHistoryTab;
