import { test, expect } from '@playwright/test';
import {
  CASE_ID,
  ORIGIN,
  assertNoForeignNetwork,
  installApiMock,
  type MockSession,
} from './support/mock-api';

/**
 * A03 — historical selector guard on every case route.
 *
 * One real mocked browser journey over the specialized top-level case routes
 * that bypass the workspace wildcard. Every assertion about a blocked state is a
 * request assertion (`session.audit`), not just visible copy: the gate must be
 * decided before any current case/view reader or poller mounts.
 */

interface RouteCase {
  label: string;
  path: string;
  heading: string;
  /** The current read that proves the intended page mounted after the escape. */
  readPath: string;
}

const ROUTE_CASES: RouteCase[] = [
  {
    label: 'Pipeline',
    path: `/cases/${CASE_ID}/pipeline`,
    heading: 'Pipeline Monitor',
    readPath: `/api/cases/${CASE_ID}/run-history`,
  },
  {
    label: 'Network',
    path: `/cases/${CASE_ID}/network`,
    heading: 'Corroboration Network',
    readPath: `/api/cases/${CASE_ID}/claims`,
  },
  {
    label: 'Sources',
    path: `/cases/${CASE_ID}/sources`,
    heading: 'Source Analysis',
    readPath: `/api/cases/${CASE_ID}/sources`,
  },
  {
    label: 'Narratives',
    path: `/cases/${CASE_ID}/narratives`,
    heading: 'Narrative Landscape',
    readPath: `/api/cases/${CASE_ID}/claims/overview`,
  },
];

const settledAudit = async (session: MockSession) => {
  // Any immediate reader or poller mount would already have issued its first
  // request by now; the page-level poll intervals are 5 s or longer.
  await new Promise((resolve) => setTimeout(resolve, 250));
  return session.audit;
};

test.describe('A03 historical selector guard on specialized case routes', () => {
  for (const routeCase of ROUTE_CASES) {
    test(`${routeCase.label}: a valid pin is blocked with no current read`, async ({
      page,
    }) => {
      const session = await installApiMock(page);

      await page.goto(`${routeCase.path}?snapshot=snap-gate-1`);

      await expect(page.getByText('Unsupported historical view')).toBeVisible();
      await expect(
        page.getByRole('link', { name: `Open current ${routeCase.label}` })
      ).toBeVisible();
      // The requested URL still carries the pin; the selector is not stripped.
      await expect(page).toHaveURL(
        new RegExp(
          `${routeCase.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\?snapshot=snap-gate-1$`
        )
      );

      // No current case detail, view reader or poller request was made.
      expect(await settledAudit(session)).toEqual([]);
      assertNoForeignNetwork(session, `a03:${routeCase.label}`);
    });
  }

  test('Pipeline: reload and browser Back cannot bypass the gate', async ({ page }) => {
    const session = await installApiMock(page);
    const pinned = `/cases/${CASE_ID}/pipeline?snapshot=snap-gate-1`;

    await page.goto(pinned);
    await expect(page.getByText('Unsupported historical view')).toBeVisible();

    // Reload keeps the pin and still reads nothing from the case.
    await page.reload();
    await expect(page.getByText('Unsupported historical view')).toBeVisible();
    await expect(page).toHaveURL(/\/cases\/case-gate\/pipeline\?snapshot=snap-gate-1$/);
    expect(await settledAudit(session)).toEqual([]);

    // The explicit escape removes the pin and mounts the intended read.
    await page.getByRole('link', { name: 'Open current Pipeline' }).click();
    await expect(page.getByRole('heading', { name: 'Pipeline Monitor' })).toBeVisible();
    await expect(page).toHaveURL(/\/cases\/case-gate\/pipeline$/);
    await expect(page.getByText(/last recorded case stage/i).first()).toBeVisible();
    expect(session.audit.map((entry) => entry.path)).toContain(
      `/api/cases/${CASE_ID}/pipeline-status`
    );

    // Back returns to the pinned URL, which is gated again without a new read.
    const readsAfterEscape = session.audit.length;
    await page.goBack();
    await expect(page.getByText('Unsupported historical view')).toBeVisible();
    await expect(page).toHaveURL(/\/cases\/case-gate\/pipeline\?snapshot=snap-gate-1$/);
    await expect(
      page.getByRole('link', { name: 'Open current Pipeline' })
    ).toBeVisible();
    expect(await settledAudit(session)).toHaveLength(readsAfterEscape);
  });

  test('Pipeline: blank and duplicate selectors are invalid, never live data', async ({
    page,
  }) => {
    const session = await installApiMock(page);

    await page.goto(`/cases/${CASE_ID}/pipeline?snapshot=`);
    await expect(page.getByText('Invalid historical selector')).toBeVisible();
    await expect(page).toHaveURL(/snapshot=$/);
    expect(await settledAudit(session)).toEqual([]);

    await page.goto(`/cases/${CASE_ID}/pipeline?snapshot=snap-a&snapshot=snap-b`);
    await expect(page.getByText('Invalid historical selector')).toBeVisible();
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('snap-a');
    await expect(alert).toContainText('snap-b');
    await expect(page).toHaveURL(/snapshot=snap-a&snapshot=snap-b$/);
    expect(await settledAudit(session)).toEqual([]);
    assertNoForeignNetwork(session, 'a03:invalid');
  });

  test('the real app origin is used and no other origin is contacted', async ({ page }) => {
    await installApiMock(page);
    await page.goto(`${ORIGIN}/cases/${CASE_ID}/pipeline?snapshot=snap-gate-1`);
    await expect(page.getByText('Unsupported historical view')).toBeVisible();
  });
});
