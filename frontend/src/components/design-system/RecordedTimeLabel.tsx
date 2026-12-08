import React from 'react';
import clsx from 'clsx';
import { describeRecordedTime } from './recorded-values';
import './RecordedTime.css';

export interface RecordedTimeLabelProps {
  /** The exact value the API recorded; never a value the reader guessed. */
  value: string | null;
  className?: string;
}

/**
 * One recorded timestamp, rendered three ways that never blur together:
 *
 * - recorded: readable local time in `<time datetime>`, with the exact UTC
 *   value beside it as text (not only in a tooltip);
 * - invalid: labelled invalid with the raw recorded value echoed back, so a
 *   legacy date cannot crash the screen or be guessed;
 * - missing: labelled as not recorded.
 */
const RecordedTimeLabel: React.FC<RecordedTimeLabelProps> = ({ value, className }) => {
  const recorded = describeRecordedTime(value);

  if (recorded.kind === 'recorded') {
    return (
      <span className={clsx('recorded-time', className)} data-time-kind="recorded">
        <time dateTime={recorded.iso} title={`Exact recorded time (UTC): ${recorded.iso}`}>
          {recorded.local}
        </time>
        <span className="recorded-time-exact">{recorded.iso} UTC</span>
      </span>
    );
  }

  if (recorded.kind === 'invalid') {
    return (
      <span className={clsx('recorded-time', className)} data-time-kind="invalid">
        <span className="recorded-time-invalid">Invalid recorded time</span>
        <code className="recorded-time-raw">{recorded.raw}</code>
      </span>
    );
  }

  return (
    <span className={clsx('recorded-time', className)} data-time-kind="missing">
      Time not recorded
    </span>
  );
};

export default RecordedTimeLabel;
