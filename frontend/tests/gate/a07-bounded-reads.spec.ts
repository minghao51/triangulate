import { test, expect } from '@playwright/test';
import {
  CASE_ID,
  RUN_READY,
  assertNoForeignNetwork,
  installApiMock,
  reportPending,
  type MockSession,
} from './support/mock-api';

/**
 * A07 — bounded reads and current-report artifacts in a real browser.
 *
 * The monitor must read one bounded `pipeline-status` family (never the full
 * case detail or the unbounded run history), and the current report's preview
 * and downloads must resolve through the proven generating run's own published
 * artifacts. A legacy path-only record disables both with an operator remedy.
 *
 * Every `/api/**` request is answered synthetically; nothing reaches a backend,
 * port 8000, a provider or the network.
 */

const pipelinePath = `/api/cases/${CASE_ID}/pipeline-status`;
const markdownDownload = `/api/cases/${CASE_ID}/investigation-runs/${RUN_READY.id}/artifacts/art-gate-markdown`;

const paths = (session: MockSession): string[] => session.audit.map((entry) => entry.path);

test('the monitor reads one bounded pipeline-status family, not the case detail', async ({
  page,
}) => {
  const session = await installApiMock(page);

  await page.goto(`/cases/${CASE_ID}/pipeline`);
  await expect(page.getByTestId('pipeline-attempt-range')).toBeVisible();

  const reads = session.audit.filter((entry) => entry.method === 'GET');
  expect(reads.length).toBeGreaterThan(0);
  // Every monitor read is the bounded projection with explicit page inputs.
  expect(reads.every((entry) => entry.path.startsWith(pipelinePath))).toBe(true);
  expect(paths(session)).not.toContain(`/api/cases/${CASE_ID}`);
  expect(paths(session)).not.toContain(`/api/cases/${CASE_ID}/run-history`);
  expect(reads[0].path).toBe(pipelinePath);
  expect(reads[0].search).toContain('limit=25');
  expect(reads[0].search).toContain('offset=0');
  // Whole-case totals are rendered from the projection, not the page length.
  await expect(page.getByText('Recorded Attempts', { exact: true })).toBeVisible();
  await expect(page.getByTestId('pipeline-last-observed')).toContainText('Last observed');
  assertNoForeignNetwork(session, 'A07 bounded monitor');
});

test('the current report downloads through its proven run artifact', async ({ page }) => {
  const session = await installApiMock(page);

  await page.goto(`/cases/${CASE_ID}/report`);
  await expect(page.getByTestId('report-content')).toBeVisible();

  const button = page.getByTestId('report-download-markdown');
  await expect(button).toBeEnabled();
  await button.click();

  await expect
    .poll(() => paths(session).filter((path) => path === markdownDownload).length)
    .toBeGreaterThan(0);
  // The old path-only endpoint is never called by the current view.
  expect(paths(session)).not.toContain(`/api/cases/${CASE_ID}/report/markdown`);
  expect(
    session.audit.some(
      (entry) =>
        entry.method === 'GET' &&
        entry.path ===
          `/api/cases/${CASE_ID}/investigation-runs/${RUN_READY.id}/artifacts`
    )
  ).toBe(true);
  assertNoForeignNetwork(session, 'A07 current report download');
});

test('a legacy path-only current report is unavailable with the operator remedy', async ({
  page,
}) => {
  const session = await installApiMock(page, {
    overrides: {
      report: {
        body: {
          ...reportPending(),
          status: 'generated',
          markdownPath: 'topic_report.md',
          manifestPath: 'manifest.json',
        },
      },
    },
  });

  await page.goto(`/cases/${CASE_ID}/report`);

  const legacy = page.getByTestId('report-current-unavailable');
  await expect(legacy).toBeVisible();
  await expect(legacy).toContainText('does not prove which grouped run published it');
  await expect(legacy).toContainText('--replay --from report');
  await expect(page.getByTestId('report-download-markdown')).toBeDisabled();
  await expect(page.getByTestId('report-download-manifest')).toBeDisabled();
  // No artifact list is requested without a proven generating run.
  expect(paths(session)).not.toContain(
    `/api/cases/${CASE_ID}/investigation-runs/null/artifacts`
  );
  expect(paths(session)).not.toContain(`/api/cases/${CASE_ID}/report/markdown`);
  assertNoForeignNetwork(session, 'A07 legacy report');
});

test('the current report never addresses another run', async ({ page }) => {
  const session = await installApiMock(page);

  await page.goto(`/cases/${CASE_ID}/report`);
  await expect(page.getByTestId('report-content')).toBeVisible();

  const artifactReads = session.audit.filter((entry) => entry.path.endsWith('/artifacts'));
  expect(artifactReads.length).toBeGreaterThan(0);
  expect(
    artifactReads.every((entry) =>
      entry.path.includes(`/investigation-runs/${RUN_READY.id}/artifacts`)
    )
  ).toBe(true);
  assertNoForeignNetwork(session, 'A07 current identity');
});
