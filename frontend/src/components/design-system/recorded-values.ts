/**
 * Recorded-value readers.
 *
 * One place that answers "what did the API actually record?" for a saved stage
 * attempt, so no reader has to guess:
 *
 * - a recorded zero duration is data, not a missing value;
 * - a missing value and an invalid value are different facts;
 * - a timestamp is rendered as an exact machine value *and* readable local
 *   time, and an unparseable legacy value is labelled rather than crashing.
 *
 * These are pure functions with no fetch, cache or state. They never invent a
 * value: unknown input stays labelled unknown.
 */

export type RecordedDuration =
  | { kind: 'zero'; text: string; milliseconds: 0 }
  | { kind: 'recorded'; text: string; milliseconds: number }
  | { kind: 'missing'; text: string; milliseconds: null }
  | { kind: 'invalid'; text: string; milliseconds: null };

const MISSING_DURATION = 'Not recorded';
const INVALID_DURATION = 'Invalid duration';

export const describeRecordedDuration = (
  value: number | null | undefined
): RecordedDuration => {
  if (value === null || value === undefined) {
    return { kind: 'missing', text: MISSING_DURATION, milliseconds: null };
  }
  if (!Number.isFinite(value) || value < 0) {
    return { kind: 'invalid', text: INVALID_DURATION, milliseconds: null };
  }
  if (value === 0) {
    return { kind: 'zero', text: '0.00s', milliseconds: 0 };
  }
  return { kind: 'recorded', text: `${(value / 1000).toFixed(2)}s`, milliseconds: value };
};

export type RecordedTime =
  | { kind: 'recorded'; iso: string; local: string; milliseconds: number }
  | { kind: 'missing' }
  | { kind: 'invalid'; raw: string };

/**
 * A recorded timestamp, split into the exact machine value (`iso`, always UTC)
 * and the operator's readable local time. Anything unparseable is `invalid`
 * with the raw recorded text preserved — never a guessed or thrown value.
 */
export const describeRecordedTime = (value: string | null | undefined): RecordedTime => {
  if (value === null || value === undefined) {
    return { kind: 'missing' };
  }
  // A legacy payload may carry a non-string; it is invalid, not missing, and
  // its raw value is preserved rather than coerced into a date.
  if (typeof value !== 'string') {
    return { kind: 'invalid', raw: String(value) };
  }
  if (value.trim() === '') {
    return { kind: 'missing' };
  }
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) {
    return { kind: 'invalid', raw: value };
  }
  try {
    const date = new Date(milliseconds);
    const iso = date.toISOString();
    return { kind: 'recorded', iso, local: date.toLocaleString(), milliseconds };
  } catch {
    return { kind: 'invalid', raw: value };
  }
};

export type RunStatusKind =
  | 'success'
  | 'error'
  | 'running'
  | 'pending'
  | 'skipped'
  | 'unknown';

export interface RecordedRunStatus {
  kind: RunStatusKind;
  /** Readable label; the status word is never a message. */
  label: string;
  /** The raw recorded status, preserved for an unrecognised value. */
  raw: string;
}

const STATUS_KINDS: Record<string, RunStatusKind> = {
  success: 'success',
  error: 'error',
  running: 'running',
  pending: 'pending',
  skipped: 'skipped',
};

const STATUS_LABELS: Record<RunStatusKind, string> = {
  success: 'Succeeded',
  error: 'Error',
  running: 'Running',
  pending: 'Pending',
  skipped: 'Skipped',
  unknown: 'Unknown status',
};

/**
 * A recorded stage-attempt status. Every known status keeps its own identity;
 * anything else is `unknown` (still labelled, never painted as an error and
 * never silently dropped).
 */
export const describeRunStatus = (value: string | null | undefined): RecordedRunStatus => {
  const raw = typeof value === 'string' ? value : '';
  const kind = STATUS_KINDS[raw] ?? 'unknown';
  return { kind, label: STATUS_LABELS[kind], raw: raw || 'not recorded' };
};
