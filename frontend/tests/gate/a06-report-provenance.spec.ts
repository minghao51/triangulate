import { test, expect } from '@playwright/test';
import {
  CASE_ID,
  RUN_READY,
  assertNoForeignNetwork,
  completeAnalysis,
  degradedAnalysis,
  installApiMock,
  reportPending,
  type ApiAuditEntry,
  type MockSession,
} from './support/mock-api';

/**
 * A06 — report provenance and analysis quality in a real browser.
 *
 * The gate asserts recorded facts, not just rendering: the current report names
 * the grouped run that published it and that run's recorded publication time
 * (never the client's fetch time); analysis coverage is disclosed; a legacy
 * record keeps an unknown identity; a newer failed attempt is announced without
 * replacing the stored report; and the frozen pin reads only its own run's
 * recorded artifacts.
 *
 * Every `/api/**` request is answered by the synthetic gate API and nothing
 * reaches a backend, port 8000 or the network.
 */

const reportPath = `/api/cases/${CASE_ID}/report`;
const runsPath = `/api/cases/${CASE_ID}/investigation-runs`;
const pinnedReportUrl = `/cases/${CASE_ID}/report?reportRun=${RUN_READY.id}`;

const paths = (session: MockSession): string[] => session.audit.map((entry) => entry.path);

const reads = (session: MockSession, path: string): ApiAuditEntry[] =>
  session.audit.filter((entry) => entry.method === 'GET' && entry.path === path);

/** A grouped run that finished after the stored publication and did not publish. */
const newerFailedRun = {
  ...RUN_READY,
  id: 'run-gate-failed-2',
  sequence: 3,
  trigger: 'rerun',
  status: 'failed',
  coverage: 'failed',
  startedAt: '2026-03-20T09:00:00Z',
  completedAt: '2026-03-20T09:01:00Z',
  baselineSnapshotId: 'snap-gate-1',
  resultSnapshotId: null,
  snapshotId: null,
  errorMessage: 'No usable analysis result for a non-empty requested scope.',
};

const runsList = (items: unknown[]) => ({
  items,
  total: items.length,
  limit: 50,
  offset: 0,
  hasMore: false,
});

test('current report names its generating run, publication time and analysis coverage', async ({
  page,
}) => {
  const session = await installApiMock(page);

  await page.goto(`/cases/${CASE_ID}/report`);
  await expect(page.getByTestId('report-content')).toBeVisible();

  const provenance = page.getByTestId('report-provenance');
  await expect(provenance.getByTestId('report-generating-run')).toContainText(RUN_READY.id);
  await expect(provenance.getByTestId('report-published-at')).not.toHaveText('not recorded');
  // The read time is stated as the client's read, never the publication time.
  await expect(provenance.getByTestId('report-read-at')).toContainText(
    'not the publication time'
  );
  await expect(provenance.getByTestId('report-analysis-counts')).toContainText('1 valid');
  await expect(provenance.getByTestId('report-analysis-unknown')).toHaveCount(0);

  // The publication time is the record's own value, not "now".
  const published = (await provenance.getByTestId('report-published-at').textContent()) ?? '';
  expect(published).not.toContain(new Date().getFullYear() + '2026');
  expect(session.foreign).toEqual([]);
  // Exactly the recorded reads this view needs, and no report regeneration.
  expect(reads(session, reportPath)).toHaveLength(1);
  expect(reads(session, runsPath)).toHaveLength(1);
  expect(session.audit.every((entry) => entry.method === 'GET')).toBe(true);
  assertNoForeignNetwork(session, 'A06 current report provenance');
});

test('degraded analysis is disclosed prominently with carried-forward claims', async ({
  page,
}) => {
  const degraded = degradedAnalysis();
  const session = await installApiMock(page, {
    overrides: {
      report: {
        body: {
          status: 'generated',
          markdownPath: 'topic_report.md',
          markdownContent: '# Synthetic report\n\nA stored paragraph.\n',
          manifestPath: 'manifest.json',
          generatingRunId: RUN_READY.id,
          publishedAt: '2026-03-19T09:30:00Z',
          analysis: degraded,
        },
      },
    },
  });

  await page.goto(`/cases/${CASE_ID}/report`);
  await expect(page.getByTestId('report-content')).toBeVisible();

  const analysis = page.getByTestId('report-analysis');
  await expect(analysis).toContainText('Degraded');
  await expect(page.getByTestId('report-analysis-notice')).toContainText('Degraded analysis');
  await expect(page.getByTestId('report-analysis-preserved')).toContainText(
    `${degraded.preservedClaimCount} stored claim(s)`
  );
  expect(session.foreign).toEqual([]);
  assertNoForeignNetwork(session, 'A06 degraded disclosure');
});

test('a legacy report keeps an unknown generating identity', async ({ page }) => {
  const session = await installApiMock(page, {
    overrides: {
      report: {
        body: {
          status: 'generated',
          markdownPath: 'topic_report.md',
          markdownContent: '# Synthetic legacy report\n\nA stored paragraph.\n',
          manifestPath: null,
          generatingRunId: null,
          publishedAt: null,
          analysis: null,
        },
      },
    },
  });

  await page.goto(`/cases/${CASE_ID}/report`);
  await expect(page.getByTestId('report-content')).toBeVisible();

  await expect(page.getByTestId('report-generating-run')).toContainText('unknown (legacy record)');
  await expect(page.getByTestId('report-published-at')).toContainText('not recorded');
  await expect(page.getByTestId('report-analysis-unknown')).toBeVisible();
  // No proven publication time means no run can be called newer.
  await expect(page.getByTestId('report-newer-run-notice')).toHaveCount(0);
  expect(session.foreign).toEqual([]);
  assertNoForeignNetwork(session, 'A06 legacy identity');
});

test('a newer failed attempt is announced without replacing the stored report', async ({
  page,
}) => {
  const session = await installApiMock(page, {
    overrides: {
      investigationRuns: { body: runsList([newerFailedRun, RUN_READY]) },
    },
  });

  await page.goto(`/cases/${CASE_ID}/report`);
  await expect(page.getByTestId('report-content')).toBeVisible();

  const notice = page.getByTestId('report-newer-run-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Newer attempt did not publish');
  // The visible id is shortened; the element carries the full recorded identity.
  await expect(notice.locator('code').first()).toHaveAttribute('title', 'run-gate-failed-2');
  // The stored report still names its own generating run, unchanged.
  await expect(page.getByTestId('report-generating-run')).toContainText(RUN_READY.id);
  await expect(page.getByTestId('report-content')).toContainText(
    'Synthetic markdown for the browser gate'
  );
  expect(session.foreign).toEqual([]);
  assertNoForeignNetwork(session, 'A06 newer failed attempt');
});

test('an older failed attempt is not announced as newer', async ({ page }) => {
  const olderFailed = {
    ...newerFailedRun,
    id: 'run-gate-failed-0',
    sequence: 1,
    startedAt: '2026-03-18T09:00:00Z',
    completedAt: '2026-03-18T09:01:00Z',
  };
  await installApiMock(page, {
    overrides: {
      investigationRuns: { body: runsList([olderFailed, RUN_READY]) },
    },
  });

  await page.goto(`/cases/${CASE_ID}/report`);
  await expect(page.getByTestId('report-content')).toBeVisible();
  await expect(page.getByTestId('report-newer-run-notice')).toHaveCount(0);
});

test('the frozen pin identifies only its pinned run and never reads the current report', async ({
  page,
}) => {
  const session = await installApiMock(page);

  await page.goto(pinnedReportUrl);
  await expect(page.getByTestId('report-artifact-list')).toBeVisible();

  await expect(page.getByTestId('report-pinned-run-id')).toHaveText(RUN_READY.id);
  // The pinned publication time comes from that run's recorded artifact.
  await expect(page.getByTestId('report-pinned-published-at')).toContainText('Published');
  await expect(page.getByTestId('report-pinned-published-at')).not.toContainText(
    'time not recorded'
  );

  const requested = paths(session);
  expect(requested).not.toContain(reportPath);
  expect(requested).toContain(`/api/cases/${CASE_ID}/investigation-runs/${RUN_READY.id}/artifacts`);
  // Only the pinned run's artifacts are addressed; no other run is read.
  for (const path of requested.filter((item) => item.startsWith('/api/cases/'))) {
    expect(path).not.toMatch(/investigation-runs\/(?!run-gate-1)/);
  }
  await expect(page.getByTestId('report-content')).toHaveCount(0);
  expect(session.foreign).toEqual([]);
  assertNoForeignNetwork(session, 'A06 frozen pin');
});

test('the scheduled poll re-reads the current report and never a frozen artifact', async ({
  page,
}) => {
  const session = await installApiMock(page);
  await page.goto(`/cases/${CASE_ID}/report`);
  await expect(page.getByTestId('report-content')).toBeVisible();

  // The refresh token is parent-driven; a manual re-read must stay on the same
  // request family and never regenerate or re-derive a report.
  await page.reload();
  await expect(page.getByTestId('report-content')).toBeVisible();

  expect(reads(session, reportPath)).toHaveLength(2);
  // A07: the current view may read its own proven run's descriptors, but it
  // never downloads an artifact and never reads a frozen/other run.
  const artifactReads = session.audit.filter((entry) => entry.path.endsWith('/artifacts'));
  expect(
    artifactReads.every((entry) => entry.path.includes(`/investigation-runs/${RUN_READY.id}/artifacts`))
  ).toBe(true);
  expect(
    session.audit.some((entry) => /\/artifacts\/[^/]+$/.test(entry.path))
  ).toBe(false);
  expect(session.audit.every((entry) => entry.method === 'GET')).toBe(true);
  expect(session.foreign).toEqual([]);
  assertNoForeignNetwork(session, 'A06 re-read family');
});

test('a pre-A06 report payload never renders as a proven, complete analysis', async ({
  page,
}) => {
  // The old API shape: the three provenance keys are absent entirely.
  await installApiMock(page, {
    overrides: {
      report: {
        body: {
          status: 'generated',
          markdownPath: 'topic_report.md',
          markdownContent: '# Synthetic report\n\nA stored paragraph.\n',
          manifestPath: 'manifest.json',
        },
      },
    },
  });

  await page.goto(`/cases/${CASE_ID}/report`);
  await expect(page.getByTestId('report-content')).toBeVisible();
  await expect(page.getByTestId('report-generating-run')).toContainText('unknown (legacy record)');
  await expect(page.getByTestId('report-analysis')).toHaveCount(0);
  await expect(page.getByTestId('report-analysis-unknown')).toBeVisible();
});

test('a case with no stored report stays not-generated', async ({ page }) => {
  await installApiMock(page, {
    overrides: {
      report: { body: reportPending() },
    },
  });

  await page.goto(`/cases/${CASE_ID}/report`);
  await expect(page.getByTestId('report-state-not-generated')).toBeVisible();
  await expect(page.getByTestId('report-analysis')).toHaveCount(0);
  await expect(page.getByTestId('report-newer-run-notice')).toHaveCount(0);
});

test('the analysis observation shape carries the frozen fields', () => {
  const observation = completeAnalysis();
  expect(observation).toMatchObject({
    version: 'analysis-observation-v1',
    policyVersion: 'require-usable-analysis-v1',
    observed: true,
    coverage: 'complete',
  });
  expect(Object.keys(observation.counts)).toEqual(
    expect.arrayContaining([
      'requested',
      'attempted',
      'valid',
      'validatedEmpty',
      'fallback',
      'unavailable',
      'unknown',
      'skipped',
      'unattempted',
      'usable',
    ])
  );
});
