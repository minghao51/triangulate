import { test, expect } from '@playwright/test';
import {
  JOURNEY,
  expectFamilies,
  expectGetOnly,
  expectNoFixtureFallback,
  expectNoForeignNetwork,
  getJson,
  identityFor,
  startAudit,
  type CliProfile,
} from './support/journey';

/**
 * A08 seeded CLI journey — real CLI exit codes and persisted invocation state.
 *
 * The harness already ran `run-pipeline --json` (expected failure) and
 * `case rerun --resume` as real subprocesses against this profile's disposable
 * SQLite database. Here the browser context re-reads the same records through
 * the configured API base and renders the recorded history, so a synthetic
 * response can never stand in for the product's own persisted outcome.
 */

const profile = JOURNEY.profiles.cli as CliProfile;
const caseId = profile.case.id;
const baseURL = process.env.A08_CLI_BASE_URL as string;

test.describe('A08 seeded CLI contract', () => {
  test('failed invocation is truthful, persisted and resumed with preserved scope', async ({
    page,
    request,
  }) => {
    const identity = identityFor('cli');
    expect(identity.caseId).toBe(caseId);
    expect(identity.query).toBe(profile.case.query);

    // 1. The real CLI evidence recorded by the harness.
    expect(profile.cliFailure.exitCode).toBe(1);
    expect(profile.cliFailure.json.exitCode).toBe(1);
    expect(profile.cliFailure.json.outcome).toBe('failed');
    expect(profile.cliFailure.json.counts.failed).toBe(1);
    expect(profile.cliFailure.json.counts.succeeded).toBe(0);
    const failedTopic = profile.cliFailure.json.topics[0];
    expect(failedTopic.outcome).toBe('failed');
    expect(failedTopic.runStatus).toBe('failed');
    expect(failedTopic.runId).toBe(profile.failedRun.id);
    expect(failedTopic.caseId).toBe(caseId);
    expect(profile.resume.exitCode).toBe(0);

    // 2. Seeded identity is checked against the API before any browser reads.
    const cases = await getJson<Array<{ id: string; query: string }>>(
      request,
      '/api/cases'
    );
    const seeded = cases.filter((item) => item.id === caseId);
    expect(seeded, 'seeded case is uniquely visible').toHaveLength(1);
    expect(seeded[0].query).toBe(profile.case.query);

    const detail = await getJson<{
      case: { id: string; counts: { articles: number } };
    }>(request, `/api/cases/${caseId}`);
    expect(detail.case.id).toBe(caseId);
    expect(detail.case.counts.articles).toBe(profile.case.storedArticleCount);

    const runList = await getJson<{ items: Array<{ id: string; status: string }> }>(
      request,
      `/api/cases/${caseId}/investigation-runs?limit=50`
    );
    const statuses = Object.fromEntries(
      runList.items.map((run) => [run.id, run.status])
    );
    expect(statuses[profile.initialRun.id]).toBe('succeeded');
    expect(statuses[profile.failedRun.id]).toBe('failed');
    expect(statuses[profile.resumedRun.id]).toBe('succeeded');

    // 3. The failed run is FAILED at INVESTIGATE and never published.
    const failedRun = await getJson<{
      status: string;
      resultSnapshotId: string | null;
      error: { stage: string } | null;
      coverageDetails: {
        articleScope: {
          selectedCount: number;
          plannedArticleIds: string[];
          exactContent: boolean;
          missingArticleIds: string[];
          mismatchedArticleIds: string[];
        };
      };
    }>(request, `/api/cases/${caseId}/investigation-runs/${profile.failedRun.id}`);
    expect(failedRun.status).toBe('failed');
    expect(failedRun.error?.stage).toBe('INVESTIGATE');
    expect(failedRun.resultSnapshotId).toBeNull();
    expect(failedRun.coverageDetails.articleScope.selectedCount).toBe(
      profile.failedRun.scopeCount
    );

    // 4. Resume preserved the ordered TRIAGE scope instead of re-reading every
    //    stored article, and proved exact content for that scope.
    const resumedRun = await getJson<{
      status: string;
      coverageDetails: {
        intent: string;
        effectiveStartStage: string;
        articleScope: {
          selectedCount: number;
          plannedArticleIds: string[];
          exactContent: boolean;
          missingArticleIds: string[];
          mismatchedArticleIds: string[];
        };
      };
    }>(
      request,
      `/api/cases/${caseId}/investigation-runs/${profile.resumedRun.id}`
    );
    expect(resumedRun.status).toBe('succeeded');
    expect(resumedRun.coverageDetails.intent).toBe('resume');
    expect(resumedRun.coverageDetails.effectiveStartStage).toBe('INVESTIGATE');
    const scope = resumedRun.coverageDetails.articleScope;
    expect(scope.selectedCount).toBe(2);
    expect(scope.plannedArticleIds).toEqual(profile.resumedRun.plannedArticleIds);
    expect(scope.exactContent).toBe(true);
    expect(scope.missingArticleIds).toEqual([]);
    expect(scope.mismatchedArticleIds).toEqual([]);
    // The stored case still has all three articles: the resumed invocation did
    // not expand its recorded two-article scope to "everything retrieved".
    expect(profile.case.storedArticleCount).toBe(3);
    expect(scope.plannedArticleIds.length).toBeLessThan(
      profile.case.storedArticleCount
    );
    expect(profile.resumedRun.analysedEventCount).toBe(2);

    // 5. The report pointer now names the resumed run; the initial run's report
    //    remained intact across the failed invocation and the resume.
    const report = await getJson<{ generatingRunId: string | null }>(
      request,
      `/api/cases/${caseId}/report`
    );
    expect(report.generatingRunId).toBe(profile.resumedRun.id);
    expect(profile.failedRun.reportGeneratingRunIdAfterFailure).toBe(
      profile.initialRun.id
    );
    expect(profile.failedRun.priorReportSha256AfterFailure).toBe(
      profile.initialRun.reportMarkdownSha256
    );

    // 6. Browser: the recorded grouped runs show both terminal outcomes.
    const audit = await startAudit(page, baseURL);
    await page.goto(`/cases/${caseId}/run-history`);
    await expect(
      page.getByRole('heading', { name: 'Grouped investigation runs' })
    ).toBeVisible();

    const failedRow = page.locator(`[data-grouped-sequence="2"]`);
    await expect(failedRow).toContainText('Failed');
    const resumedRow = page.locator(`[data-grouped-sequence="3"]`);
    await expect(resumedRow).toContainText('Succeeded');
    const initialRow = page.locator(`[data-grouped-sequence="1"]`);
    await expect(initialRow).toContainText('Succeeded');

    await audit.settle();
    expectGetOnly(audit);
    expectNoForeignNetwork(audit, 'a08 cli run history');
    expectNoFixtureFallback(audit);
    // The workspace plus this tab's two readers; no report or pipeline read is
    // performed just to render run history.
    expectFamilies(audit, [
      'GET /api/cases/:id',
      'GET /api/cases/:id/investigation-runs?limit=25&offset=0',
      'GET /api/cases/:id/run-history',
    ]);

    // 7. Browser: the saved stage attempts include the failed attempt.
    await page.goto(`/cases/${caseId}/pipeline`);
    await expect(page.getByRole('heading', { name: 'Pipeline Monitor' })).toBeVisible();
    await expect(page.locator('[data-attempt-status="error"]').first()).toBeVisible();
    await expect(
      page.getByText('Recorded Attempts', { exact: true })
    ).toBeVisible();
  });
});
