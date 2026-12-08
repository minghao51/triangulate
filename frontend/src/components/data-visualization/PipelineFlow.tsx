import React, { useState } from 'react';
import type {
  CaseStage,
  RunHistoryItem,
  StageAttemptSummary,
} from '../../types/backend-models';
import Card, { CardHeader, CardTitle, CardBody } from '../design-system/Card';
import RecordedTimeLabel from '../design-system/RecordedTimeLabel';
import {
  describeRecordedDuration,
  describeRunStatus,
} from '../design-system/recorded-values';
import './PipelineFlow.css';

export interface PipelineFlowProps {
  currentStage: CaseStage;
  runHistory: RunHistoryItem[];
  /**
   * Server-computed latest attempt per stage. When supplied, the stage outcome
   * comes from here instead of being re-derived from the (possibly paged)
   * attempt list, so a stage whose last attempt is on another page is still
   * honest. `latestDeterminable === false` renders as unrecorded, never guessed.
   */
  stageSummaries?: StageAttemptSummary[];
  onStageClick?: (stage: CaseStage) => void;
  className?: string;
}

/**
 * The workflow order below is configuration, not observed telemetry. No stage is
 * inferred as completed/running from its position relative to the case's stage
 * pointer; every execution state comes from saved stage attempts only.
 */
const STAGES: CaseStage[] = [
  'BOOTSTRAP',
  'RETRIEVE',
  'TRIAGE',
  'INVESTIGATE',
  'ARBITRATE',
  'REPORT',
  'REVIEW',
];

export type StageOutcome =
  | 'success'
  | 'error'
  | 'running'
  | 'pending'
  | 'skipped'
  | 'unrecorded';

const parseTimestamp = (value: string | null): number | null => {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const mapStatus = (status: RunHistoryItem['status']): StageOutcome => {
  switch (status) {
    case 'success':
    case 'error':
    case 'running':
    case 'pending':
    case 'skipped':
      return status;
    default:
      return 'unrecorded';
  }
};

/**
 * Outcome of the latest recorded attempt for a stage.
 *
 * - No rows: unrecorded.
 * - One row: that row's own recorded status (its timestamp is irrelevant).
 * - Several rows: the latest attempt is only determinable when *every* row has a
 *   usable timestamp. A missing/invalid timestamp on any row makes the ordering
 *   unknown, so nothing is claimed rather than guessing from array order.
 * - Tied latest timestamps with conflicting statuses: also unknown.
 */
const getStageOutcome = (
  stage: CaseStage,
  runHistory: RunHistoryItem[]
): StageOutcome => {
  const runs = runHistory.filter((run) => run.stage === stage);

  if (runs.length === 0) return 'unrecorded';
  if (runs.length === 1) return mapStatus(runs[0].status);

  const times = runs.map((run) => parseTimestamp(run.timestamp));
  if (times.some((time) => time === null)) return 'unrecorded';

  const numericTimes = times as number[];
  const latestTime = Math.max(...numericTimes);
  const latestRuns = runs.filter((_, index) => numericTimes[index] === latestTime);
  const distinctStatuses = new Set(latestRuns.map((run) => run.status));

  // Conflicting statuses at the same latest timestamp cannot be ordered.
  if (distinctStatuses.size !== 1) return 'unrecorded';

  return mapStatus(latestRuns[0].status);
};

const OUTCOME_LABELS: Record<StageOutcome, string> = {
  success: 'Succeeded',
  error: 'Error',
  running: 'Running',
  pending: 'Pending',
  skipped: 'Skipped',
  unrecorded: 'Unrecorded',
};

const recordedModels = (stage: CaseStage, runHistory: RunHistoryItem[]): string => {
  const models = Array.from(
    new Set(
      runHistory
        .filter((run) => run.stage === stage)
        .map((run) => run.model)
        .filter((model): model is string => Boolean(model))
    )
  );
  return models.length > 0 ? models.join(', ') : 'Not provided';
};

export const PipelineFlow: React.FC<PipelineFlowProps> = ({
  currentStage,
  runHistory,
  stageSummaries,
  onStageClick,
  className = '',
}) => {
  const [selectedStage, setSelectedStage] = useState<CaseStage | null>(null);
  const summaryByStage = new Map(
    (stageSummaries ?? []).map((summary) => [summary.stage, summary])
  );
  const outcomeFor = (stage: CaseStage): StageOutcome => {
    const summary = summaryByStage.get(stage);
    if (!summary) return getStageOutcome(stage, runHistory);
    if (!summary.latestDeterminable || !summary.latest) return 'unrecorded';
    return mapStatus(summary.latest.status);
  };
  const attemptsTotalFor = (stage: CaseStage): number => {
    const summary = summaryByStage.get(stage);
    if (summary) return summary.attemptsTotal;
    return runHistory.filter((run) => run.stage === stage).length;
  };

  const handleStageClick = (stage: CaseStage) => {
    setSelectedStage(stage);
    if (onStageClick) onStageClick(stage);
  };

  return (
    <div className={`pipeline-flow ${className}`.trim()}>
      <Card className="pipeline-flow-card">
        <CardHeader>
          <CardTitle>Pipeline Progress</CardTitle>
        </CardHeader>

        <CardBody>
          {/* One compact, always-visible legend keeps recorded and configured
              facts distinct; the longer caveat lives in one disclosure instead
              of being repeated as a paragraph above and below the track. */}
          <p className="pipeline-flow-legend" data-testid="pipeline-flow-order-legend">
            <span className="pipeline-flow-legend-item">
              <span className="pipeline-flow-legend-key" aria-hidden="true">1–7</span>
              Configured order
            </span>
            <span className="pipeline-flow-legend-item">
              <span className="pipeline-flow-legend-key" aria-hidden="true">✓ ✕ ●</span>
              State recorded on saved stage attempts
            </span>
          </p>

          <details className="pipeline-flow-caveat">
            <summary>How to read this: recorded vs configured</summary>
            <p className="pipeline-flow-note">
              Stage states come from saved stage attempts. The order below is the configured
              workflow order, not evidence that a stage ran.
            </p>
          </details>

          <div className="pipeline-flow-track">
            <div className="pipeline-flow-line" aria-hidden="true" />

            <ol className="pipeline-flow-stages">
              {STAGES.map((stage, index) => {
                const outcome = outcomeFor(stage);
                const isPointer = stage === currentStage;
                const isSelected = selectedStage === stage;

                return (
                  <li key={stage} className="pipeline-flow-stage">
                    <button
                      type="button"
                      data-stage={stage}
                      data-outcome={outcome}
                      aria-label={`Stage ${stage}: ${OUTCOME_LABELS[outcome]}${isPointer ? ', last recorded case stage' : ''}`}
                      aria-pressed={isSelected}
                      onClick={() => handleStageClick(stage)}
                      className={`pipeline-flow-stage-target pipeline-flow-stage-target--${outcome} ${isSelected ? 'pipeline-flow-stage-target--selected' : ''}`}
                    >
                      <span className="pipeline-flow-node" aria-hidden="true">
                        <span className="pipeline-flow-node-index">{index + 1}</span>
                        <span className="pipeline-flow-node-state">
                          {outcome === 'success'
                            ? '✓'
                            : outcome === 'error'
                              ? '✕'
                              : outcome === 'running'
                                ? '●'
                                : '–'}
                        </span>
                      </span>

                      <span className="pipeline-flow-stage-label">
                        <span className="pipeline-flow-stage-name">{stage}</span>
                        <span
                          className={`pipeline-flow-stage-outcome pipeline-flow-stage-outcome--${outcome}`}
                        >
                          {OUTCOME_LABELS[outcome]}
                        </span>
                        {isPointer && (
                          <span className="pipeline-flow-stage-pointer">
                            Last recorded case stage
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>

          {selectedStage ? (
            <div className="pipeline-flow-details">
              <h4 className="pipeline-flow-details-title">{selectedStage} stage attempts</h4>

              <div className="pipeline-flow-detail-grid">
                <div>
                  <div className="pipeline-flow-detail-label">Recorded outcome</div>
                  <div className="pipeline-flow-detail-value">
                    {OUTCOME_LABELS[outcomeFor(selectedStage)]}
                  </div>
                </div>
                <div>
                  <div className="pipeline-flow-detail-label">Recorded models</div>
                  <div className="pipeline-flow-detail-value">{recordedModels(selectedStage, runHistory)}</div>
                </div>
                <div>
                  <div className="pipeline-flow-detail-label">Saved attempts</div>
                  <div className="pipeline-flow-detail-value">
                    {attemptsTotalFor(selectedStage)}
                  </div>
                </div>
              </div>

              <div className="pipeline-flow-attempts">
                <div className="pipeline-flow-detail-label">Recorded attempts</div>
                {runHistory.filter((run) => run.stage === selectedStage).length === 0 ? (
                  <div className="pipeline-flow-empty">
                    {attemptsTotalFor(selectedStage) > 0
                      ? `${attemptsTotalFor(selectedStage)} attempt(s) are recorded for this stage, none on the current page.`
                      : 'No attempt is recorded for this stage.'}
                  </div>
                ) : (
                  <ul className="pipeline-flow-attempt-list">
                    {runHistory
                      .filter((run) => run.stage === selectedStage)
                      .map((run) => {
                        const duration = describeRecordedDuration(run.durationMs);
                        const status = describeRunStatus(run.status);

                        return (
                          <li
                            key={run.id}
                            className="pipeline-flow-attempt"
                            data-attempt-id={run.id}
                          >
                            <span className="pipeline-flow-attempt-head">
                              <span className="pipeline-flow-attempt-model">
                                {run.model || 'Model not recorded'}
                              </span>
                              <span
                                className={`pipeline-flow-attempt-status pipeline-flow-attempt-status--${status.kind}`}
                                data-attempt-status
                                data-status-kind={status.kind}
                              >
                                {status.label}
                              </span>
                            </span>

                            <span
                              className="pipeline-flow-attempt-meta"
                              data-attempt-duration-kind={duration.kind}
                            >
                              {`${duration.text} · ${run.status}${
                                run.fallbackCount > 0
                                  ? ` · ${run.fallbackCount} fallback`
                                  : ''
                              }`}
                            </span>

                            {run.message ? (
                              <p className="pipeline-flow-attempt-detail" data-attempt-detail>
                                <span className="pipeline-flow-attempt-detail-label">Detail</span>
                                {run.message}
                              </p>
                            ) : null}

                            <RecordedTimeLabel
                              className="pipeline-flow-attempt-time"
                              value={run.timestamp}
                            />
                          </li>
                        );
                      })}
                  </ul>
                )}
              </div>
            </div>
          ) : (
            <div className="pipeline-flow-details">
              <h4 className="pipeline-flow-details-title">
                {currentStage} — last recorded case stage
              </h4>
              <p className="pipeline-flow-note">
                This is the case's recorded stage pointer. It does not prove the stage is running or
                that earlier stages succeeded.
              </p>

              <div className="pipeline-flow-detail-grid">
                <div>
                  <div className="pipeline-flow-detail-label">Recorded attempts for this stage</div>
                  <div className="pipeline-flow-detail-value">
                    {runHistory.filter((run) => run.stage === currentStage).length}
                  </div>
                </div>
                <div>
                  <div className="pipeline-flow-detail-label">Recorded errors</div>
                  <div className="pipeline-flow-detail-value">
                    {runHistory.filter((run) => run.stage === currentStage && run.status === 'error').length}
                  </div>
                </div>
                <div>
                  <div className="pipeline-flow-detail-label">Recorded models</div>
                  <div className="pipeline-flow-detail-value">
                    {recordedModels(currentStage, runHistory)}
                  </div>
                </div>
              </div>
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
};

export default PipelineFlow;
