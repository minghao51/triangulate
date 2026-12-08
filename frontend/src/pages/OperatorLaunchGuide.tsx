import React, { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Card, { CardBody, CardHeader, CardTitle } from '../components/design-system/Card';
import './OperatorLaunchGuide.css';

/**
 * Operator launch guide.
 *
 * Every command and endpoint below exists today. The web UI exposes exactly
 * three POST families (case review actions, exception actions, annotations);
 * case creation, ingestion, reruns, search-index rebuilds and writer recovery
 * are CLI-only. Nothing here claims notifications, scheduling, RBAC or
 * deployment control.
 *
 * The copy action copies the exact documented command. It adds no browser
 * action that could create a case or start a pipeline: creating and running
 * happen in the CLI, and the browser only reads the recorded result.
 */

const WRITE_SURFACE = [
  'POST /api/cases/{case-id}/review-actions/review',
  'POST /api/cases/{case-id}/review-actions/exceptions/{exception-id}',
  'POST /api/cases/{case-id}/annotations',
];

const CLI_COMMANDS: { command: string; purpose: string }[] = [
  {
    command: 'uv run triangulate fetch-topic "Gaza ceasefire negotiations"',
    purpose: 'Create a case from a topic query (case creation).',
  },
  {
    command: 'uv run triangulate osint ingest --tool <tool> --file <artifact> --case-id <case-id>',
    purpose: 'Ingest an OSINT artifact into an existing case.',
  },
  {
    command: 'uv run triangulate case rerun <case-id> --from retrieve',
    purpose: 'Rerun the pipeline for a case from a recorded stage.',
  },
  {
    command: 'uv run triangulate case rebuild-search <case-id>',
    purpose: 'Rebuild one case’s search-index rows (the only repair path for a search 503).',
  },
  {
    command: 'uv run triangulate case interrupt <case-id> --reason "<why>"',
    purpose: 'CLI-only writer recovery when a case writer must be interrupted.',
  },
  {
    command: 'uv run triangulate case evaluate <case-id>',
    purpose: 'Store an evaluation record; the HTTP evaluation reader never creates one.',
  },
];

const WORKFLOW_STEPS = [
  'Create the case or ingest material from the CLI.',
  'Run or rerun the pipeline from the CLI.',
  'Review recorded status, counts, exceptions and outputs in the web interface.',
  'Resolve exceptions, record review decisions and write annotations — the three POST families above.',
];

type CopyState = 'idle' | 'copied' | 'manual';

interface CliCommandProps {
  command: string;
  purpose: string;
}

const COPIED_MESSAGE = 'Copied the exact command to the clipboard.';
const MANUAL_MESSAGE =
  'Clipboard unavailable — the exact command is selected below; press Ctrl+C (⌘C on macOS) to copy it.';

/**
 * One documented command with its copy action.
 *
 * When the clipboard API is missing or refuses, the command text is selected so
 * the operator can copy it manually, and the reason is announced in a
 * `role="status"` line. Feedback never claims a copy that did not happen.
 */
const CliCommand: React.FC<CliCommandProps> = ({ command, purpose }) => {
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const codeRef = useRef<HTMLElement | null>(null);

  /** Select the rendered command text; returns false when selection is blocked. */
  const selectCommandText = useCallback((): boolean => {
    const node = codeRef.current;
    if (!node) return false;
    try {
      const selection = window.getSelection();
      if (!selection) return false;
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    } catch {
      return false;
    }
  }, []);

  const handleCopy = useCallback(async () => {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    try {
      if (!clipboard || typeof clipboard.writeText !== 'function') {
        throw new Error('Clipboard API unavailable');
      }
      await clipboard.writeText(command);
      setCopyState('copied');
    } catch {
      selectCommandText();
      setCopyState('manual');
    }
  }, [command, selectCommandText]);

  return (
    <div className="operator-guide-command">
      <pre className="operator-command">
        <code ref={codeRef}>{command}</code>
      </pre>
      <div className="operator-guide-command-actions">
        <button
          type="button"
          className="operator-copy-button"
          aria-label={`Copy command: ${command}`}
          onClick={() => {
            void handleCopy();
          }}
        >
          {copyState === 'copied' ? 'Copied' : 'Copy command'}
        </button>
        <button
          type="button"
          className="operator-copy-button operator-copy-button--secondary"
          aria-label={`Select command: ${command}`}
          onClick={() => {
            setCopyState(selectCommandText() ? 'manual' : 'idle');
          }}
        >
          Select text
        </button>
      </div>
      <p className="operator-guide-note">{purpose}</p>
      {copyState !== 'idle' ? (
        <p
          className={`operator-copy-status operator-copy-status--${copyState}`}
          role="status"
        >
          {copyState === 'copied' ? COPIED_MESSAGE : MANUAL_MESSAGE}
        </p>
      ) : null}
    </div>
  );
};

const OperatorLaunchGuide: React.FC = () => (
  <div className="operator-guide">
    <div className="operator-guide-header">
      <h1>Operator Launch Guide</h1>
      <p>
        Triangulate runs from the CLI and background workers. The website reads persisted case
        state and writes only review decisions, exception actions and annotations. It does not
        create cases, ingest material or start pipeline runs.
      </p>
    </div>

    <div className="operator-guide-grid">
      <Card className="glass-panel">
        <CardHeader>
          <CardTitle>Web Write Surface (Exactly Three POST Families)</CardTitle>
        </CardHeader>
        <CardBody>
          <div className="operator-guide-commands">
            {WRITE_SURFACE.map((endpoint) => (
              <pre key={endpoint} className="operator-command">
                <code>{endpoint}</code>
              </pre>
            ))}
          </div>
          <p className="operator-guide-note">
            Everything else over HTTP is a GET reader. There is no notifications endpoint, no
            scheduling endpoint, no role or permission endpoint and no deployment control.
          </p>
        </CardBody>
      </Card>

      <Card className="glass-panel">
        <CardHeader>
          <CardTitle>Canonical Workflow</CardTitle>
        </CardHeader>
        <CardBody>
          <ol className="operator-guide-list">
            {WORKFLOW_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </CardBody>
      </Card>
    </div>

    <Card className="glass-panel">
      <CardHeader>
        <CardTitle>Next action</CardTitle>
      </CardHeader>
      <CardBody>
        <div className="operator-next-action" data-testid="operator-next-action">
          <ol className="operator-guide-list">
            <li>
              Create the case and run the pipeline <strong>in the CLI</strong>, using the exact
              command below. Nothing on this page starts a run from the browser.
            </li>
            <li>
              After the CLI recorded the run, open{' '}
              <strong>Case Explorer</strong> to read its recorded progress, exceptions and
              outputs.
            </li>
          </ol>
          <Link className="operator-next-action-link" to="/cases">
            Open Case Explorer
          </Link>
        </div>
      </CardBody>
    </Card>

    <Card className="glass-panel">
      <CardHeader>
        <CardTitle>CLI Commands</CardTitle>
      </CardHeader>
      <CardBody>
        <div className="operator-guide-commands">
          {CLI_COMMANDS.map((item) => (
            <CliCommand key={item.command} command={item.command} purpose={item.purpose} />
          ))}
        </div>
      </CardBody>
    </Card>
  </div>
);

export default OperatorLaunchGuide;
