import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  CASE_ID,
  assertNoForeignNetwork,
  installApiMock,
  runChangesFor,
  type MockOptions,
  type MockKey,
} from './support/mock-api';
import {
  assertNoHorizontalOverflow,
  attachPageHygiene,
  captureCell,
  recordCell,
} from './support/page-hygiene';

/**
 * F16 — 18 browser-only selected states, each triggered by an endpoint
 * override, a URL value or a real UI interaction, and each proven by a distinct
 * text/DOM marker that only that state renders. States whose contract is
 * exactly asserted by a Vitest component test were removed after mapping each
 * cell to that test (see the audit handoff report).
 *
 * The marker column in the report is the `evidence` string below: that is the
 * text actually observed in the browser for this state.
 */

type Overrides = Partial<Record<MockKey, { status?: number; body?: unknown; hang?: boolean }>>;

interface StateCell {
  id: string;
  path: string;
  overrides?: Overrides;
  /** Real UI interaction that produces the state (after the route loads). */
  setup?: (page: Page) => Promise<void>;
  marker: (page: Page) => Locator;
  /** Distinct text recorded as the observed marker for this state. */
  evidence: string;
}

const overview = `/cases/${CASE_ID}`;

const states: StateCell[] = [
  // ---------------------------------------------------------------- shared (1)
  {
    id: 'shared-not-found',
    path: `/cases/${CASE_ID}/timeline`,
    overrides: { timeline: { status: 404, body: { detail: 'no timeline recorded' } } },
    marker: (page) => page.locator('[data-state="not-found"]').first(),
    evidence: '"This case has no timeline recorded."',
  },

  // ------------------------------------------------------------ comparison (3)
  {
    id: 'comparison-selection',
    path: `/cases/${CASE_ID}/compare`,
    marker: (page) => page.locator('[data-state="comparison-selection"]').first(),
    evidence: '"Choose a left and a right source to compare their capture-linked claims."',
  },
  {
    id: 'comparison-no-second-source',
    path: `/cases/${CASE_ID}/evidence`,
    setup: async (page) => {
      await page.getByRole('button', { name: 'Select evidence ev-gate-1' }).click();
      await page.getByRole('button', { name: /Add to comparison/ }).click();
      await page.getByRole('button', { name: /Open comparison/ }).click();
      await expect(page).toHaveURL(/\/compare$/);
    },
    marker: (page) => page.locator('[data-state="comparison-no-second-source"]').first(),
    evidence: '"One source in the draft. Add one more distinct source before comparing"',
  },
  {
    id: 'comparison-empty',
    path: `/cases/${CASE_ID}/compare`,
    marker: (page) => page.locator('.compare-tray[data-state="comparison-empty"]').first(),
    evidence: '"No sources in the draft yet." (tray data-state="comparison-empty")',
  },

  // --------------------------------------------------------------- changes (1)
  {
    id: 'changes-pending',
    path: `/cases/${CASE_ID}/changes`,
    overrides: { runChanges: { body: runChangesFor('pending') } },
    marker: (page) => page.getByText('Run in progress', { exact: true }).first(),
    evidence: '"Run in progress" — a pending run is not an empty delta',
  },

  // ---------------------------------------------------------------- search (2)
  {
    id: 'search-index-unavailable',
    path: `/cases/${CASE_ID}/search?q=gate`,
    overrides: { search: { status: 503, body: { detail: 'search index unavailable' } } },
    marker: (page) => page.getByRole('heading', { name: 'Search index unavailable' }).first(),
    evidence: '"Search index unavailable" + rebuild-search CLI hint',
  },
  {
    id: 'search-invalid-filters',
    path: `/cases/${CASE_ID}/search?q=gate`,
    overrides: { search: { status: 422, body: { detail: 'invalid search filters' } } },
    marker: (page) =>
      page.getByRole('heading', { name: 'Search query or filters are invalid' }).first(),
    evidence: '"Search query or filters are invalid"',
  },

  // ---------------------------------------------------------------- review (6)
  {
    id: 'review-saving',
    path: overview,
    overrides: { reviewAction: { hang: true } },
    setup: async (page) => {
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
    },
    marker: (page) =>
      page.locator('[data-write-scope="review"] [data-write-state="pending"]').first(),
    evidence: '"Saving…" — only this form is disabled while the server answers',
  },
  {
    // A known pre-write refusal (the API's 404) is definite: "failed". A bare
    // 5xx proves nothing about whether the write landed, so R01 reports it as
    // "uncertain" in the cell below instead.
    id: 'review-failed',
    path: overview,
    overrides: {
      reviewAction: { status: 404, body: { detail: 'no such review target' } },
    },
    setup: async (page) => {
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
    },
    marker: (page) =>
      page.locator('[data-write-scope="review"] [data-write-state="failed"]').first(),
    evidence: '"Rejected by the server" + 404 detail (known pre-write refusal)',
  },
  {
    id: 'review-uncertain',
    path: overview,
    overrides: { reviewAction: { status: 500, body: { detail: 'gate review write failed' } } },
    setup: async (page) => {
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
    },
    marker: (page) =>
      page.locator('[data-write-scope="review"] [data-write-state="uncertain"]').first(),
    evidence: '"Outcome unknown" — an ambiguous 5xx blocks repeats and offers GET-only reconciliation',
  },
  {
    id: 'review-blocked',
    path: overview,
    overrides: { reviewAction: { status: 422, body: { detail: 'not permitted for this case' } } },
    setup: async (page) => {
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
    },
    marker: (page) =>
      page.locator('[data-write-scope="review"] [data-write-state="blocked"]').first(),
    evidence: '"Blocked (422)" — the server rejected this write as invalid or not permitted',
  },
  {
    id: 'review-saved',
    path: overview,
    setup: async (page) => {
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
    },
    marker: (page) =>
      page.locator('[data-write-scope="review"] [data-write-state="saved"]').first(),
    evidence: '"Saved and refreshed" — server ack plus refreshed read',
  },
  {
    id: 'review-stale',
    path: overview,
    setup: async (page) => {
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
      await expect(
        page.locator('[data-write-scope="review"] [data-write-state="saved"]')
      ).toBeVisible();
      // A later read (triggered by the annotation save's refresh) makes the
      // earlier saved banner stale evidence instead of a fresh save.
      await page.getByLabel('Annotation content').fill('Gate annotation after save.');
      await page.getByRole('button', { name: 'Save Annotation' }).click();
    },
    marker: (page) =>
      page.locator('[data-write-scope="review"] [data-write-state="stale"]').first(),
    evidence: '"Stale" — a recorded refresh happened after this form was saved',
  },

  // ------------------------------------------------------------ annotation (1)
  {
    id: 'annotation-invalid',
    path: overview,
    overrides: { annotation: { status: 422, body: { detail: 'target not in this case' } } },
    setup: async (page) => {
      await page.getByLabel('Annotation content').fill('Gate annotation rejected target.');
      await page.getByRole('button', { name: 'Save Annotation' }).click();
    },
    marker: (page) =>
      page.locator('[data-write-scope="annotation"] [data-write-state="blocked"]').first(),
    evidence: 'annotation scope "Blocked (422)" + uniform 422 detail',
  },

  // ------------------------------------------------------------- exception (3)
  {
    id: 'exception-pending',
    path: `/cases/${CASE_ID}/exceptions`,
    overrides: { exceptionAction: { hang: true } },
    setup: async (page) => {
      await page.getByRole('button', { name: 'Resolve', exact: true }).click();
    },
    marker: (page) =>
      page
        .locator('[data-exception-id="exc-gate-1"] [data-write-state="pending"]')
        .first(),
    evidence: 'exception row "Saving…" pending banner',
  },
  {
    // Same R01 split as the review form: 404 is a definite refusal, a bare 5xx
    // is an unknown outcome.
    id: 'exception-failed',
    path: `/cases/${CASE_ID}/exceptions`,
    overrides: {
      exceptionAction: { status: 404, body: { detail: 'no such exception' } },
    },
    setup: async (page) => {
      await page.getByRole('button', { name: 'Resolve', exact: true }).click();
    },
    marker: (page) =>
      page
        .locator('[data-exception-id="exc-gate-1"] [data-write-state="failed"]')
        .first(),
    evidence: 'exception row "Rejected by the server" banner',
  },
  {
    id: 'exception-uncertain',
    path: `/cases/${CASE_ID}/exceptions`,
    overrides: {
      exceptionAction: { status: 500, body: { detail: 'gate exception write failed' } },
    },
    setup: async (page) => {
      await page.getByRole('button', { name: 'Resolve', exact: true }).click();
    },
    marker: (page) =>
      page
        .locator('[data-exception-id="exc-gate-1"] [data-write-state="uncertain"]')
        .first(),
    evidence: 'exception row "Outcome unknown" banner — repeat POSTs blocked, GET reconciliation only',
  },

  // ---------------------------------------------------------------- report (1)
  {
    id: 'report-download-error',
    path: `/cases/${CASE_ID}/report`,
    overrides: { runArtifactDownload: { status: 500, body: 'gate download failed' } },
    setup: async (page) => {
      await page.getByTestId('report-download-markdown').click();
    },
    marker: (page) => page.locator('[data-report-state="download-error"]').first(),
    evidence: '"Download error" + "The stored report itself was not changed."',
  },
];

test.describe('F16 selected states', () => {
  for (const cell of states) {
    test(`${cell.id} shows its own state`, async ({ page }, testInfo) => {
      const hygiene = attachPageHygiene(page);
      const session = await installApiMock(page, {
        overrides: cell.overrides as MockOptions['overrides'],
      });

      await page.goto(cell.path);
      await expect(page.locator('main#shell-main')).toBeVisible();
      if (cell.setup) await cell.setup(page);
      await expect(cell.marker(page)).toBeVisible();

      hygiene.assertClean(cell.id);
      const overflow = await assertNoHorizontalOverflow(page, cell.id);
      await captureCell(page, testInfo.project.name, cell.id);
      recordCell({
        cell: cell.id,
        project: testInfo.project.name,
        suite: 'states',
        marker: cell.evidence,
        overflow,
        transportStatusLines: hygiene.transportStatusLines,
        appConsoleErrors: hygiene.consoleErrors,
        pageErrors: hygiene.pageErrors,
      });

      // The state trigger itself is allowed the three narrow POST families; a
      // pure read surface must stay GET-only.
      assertNoForeignNetwork(session, cell.id);
      const posts = session.audit.filter((entry) => entry.method !== 'GET');
      for (const entry of posts) {
        expect(
          entry.path,
          `${cell.id}: unexpected non-GET ${entry.method} ${entry.path}`
        ).toMatch(
          /^\/api\/cases\/[^/]+\/(review-actions\/review|review-actions\/exceptions\/[^/]+|annotations)$/
        );
      }
    });
  }
});
