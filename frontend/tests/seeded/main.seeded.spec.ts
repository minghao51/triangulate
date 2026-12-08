import { test, expect } from '@playwright/test';
import {
  JOURNEY,
  artifactPath,
  expectArtifactResponse,
  expectFamilies,
  expectGetOnly,
  expectNoFixtureFallback,
  expectNoForeignNetwork,
  forbiddenPathTokens,
  getApiPath,
  getJson,
  identityFor,
  startAudit,
  type MainProfile,
} from './support/journey';

/**
 * A08 seeded main journey — pipeline history, effective graph truth, report
 * provenance and same-case historical isolation over the real seeded data.
 *
 * Every read here is a GET through the configured Vite/API base; the static
 * fixture fallback is disabled by the harness. The case was seeded through the
 * real service and CLI, and its identity was verified against SQLite and the
 * API before this spec ran.
 */

const profile = JOURNEY.profiles.main as MainProfile;
const caseId = profile.case.id;
const baseURL = process.env.A08_MAIN_BASE_URL as string;
const currentRunId = profile.resumedRun.id;
const frozenRunId = profile.frozenReport.runId;

test.describe('A08 seeded main journey', () => {
  test('pipeline attempts and history are inspectable with the keyboard', async ({
    page,
  }) => {
    const identity = identityFor('main');
    expect(identity.caseId).toBe(caseId);
    expect(identity.runIds).toContain(profile.initialRun.id);
    expect(identity.runIds).toContain(profile.failedRun.id);
    expect(identity.runIds).toContain(profile.resumedRun.id);

    const audit = await startAudit(page, baseURL);
    await page.goto(`/cases/${caseId}/pipeline`);
    await expect(page.getByRole('heading', { name: 'Pipeline Monitor' })).toBeVisible();

    // The whole-case attempt aggregates are real persisted attempts.
    await expect(
      page.getByText('Recorded Attempts', { exact: true })
    ).toBeVisible();
    await expect(page.locator('[data-attempt-status="error"]').first()).toBeVisible();

    // Keyboard access to the same saved attempts.
    const stageButton = page.getByRole('button', { name: /^Stage INVESTIGATE:/ });
    await stageButton.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'INVESTIGATE stage attempts' })
    ).toBeVisible();
    const attempts = page.locator('.pipeline-flow-attempt');
    expect(await attempts.count()).toBeGreaterThanOrEqual(2);
    await expect(
      page.locator('.pipeline-flow-attempt [data-status-kind="error"]').first()
    ).toBeVisible();
    await expect(
      page.locator('.pipeline-flow-attempt [data-status-kind="success"]').first()
    ).toBeVisible();

    await audit.settle();
    expectGetOnly(audit);
    expectNoForeignNetwork(audit, 'a08 main pipeline');
    expectNoFixtureFallback(audit);
    // A07: one bounded projection, no case-detail serialization or report IO.
    expectFamilies(audit, [
      'GET /api/cases/:id/pipeline-status?limit=25&offset=0',
    ]);
  });

  test('run history shows the failed and resumed grouped runs', async ({ page }) => {
    const audit = await startAudit(page, baseURL);
    await page.goto(`/cases/${caseId}/run-history`);
    await expect(
      page.getByRole('heading', { name: 'Grouped investigation runs' })
    ).toBeVisible();

    await expect(page.locator('[data-grouped-sequence="1"]')).toContainText(
      'Succeeded'
    );
    await expect(page.locator('[data-grouped-sequence="2"]')).toContainText(
      'Failed'
    );
    await expect(page.locator('[data-grouped-sequence="3"]')).toContainText(
      'Succeeded'
    );

    await audit.settle();
    expectGetOnly(audit);
    expectNoForeignNetwork(audit, 'a08 main run history');
    expectNoFixtureFallback(audit);
    expectFamilies(audit, [
      'GET /api/cases/:id',
      'GET /api/cases/:id/investigation-runs?limit=25&offset=0',
      'GET /api/cases/:id/run-history',
    ]);
  });

  test('effective evidence edge wins over the conflicting raw relation', async ({
    page,
  }) => {
    expect(profile.rawEffectiveConflict.rawRelation).toBe('supports');
    expect(profile.rawEffectiveConflict.effectiveRelation).toBe('reported_by');

    const audit = await startAudit(page, baseURL);
    await page.goto(`/cases/${caseId}/network`);
    await expect(
      page.getByRole('heading', { name: 'Corroboration Network' })
    ).toBeVisible();
    await expect(page.getByTestId('network-relationship-list')).toBeVisible();

    // The stored raw value says "supports"; the resolved effective relation is
    // "reported by" because the collector is an extractor, not an assessor.
    await expect(
      page.locator('[data-relation="reported_by"]').first()
    ).toBeVisible();
    await expect(page.locator('[data-relation="supports"]')).toHaveCount(0);
    await expect(
      page.getByText('Raw stored value (diagnostic): supports').first()
    ).toBeVisible();
    await expect(page.getByTestId('network-legend')).toContainText('Reported by');

    await audit.settle();
    expectGetOnly(audit);
    expectNoForeignNetwork(audit, 'a08 main network');
    expectNoFixtureFallback(audit);
    expectFamilies(audit, [
      'GET /api/cases/:id/claims/overview',
      'GET /api/cases/:id/evidence',
      'GET /api/cases/:id/parties',
    ]);
  });

  test('current and older frozen report downloads keep bytes, media and no path', async ({
    request,
  }) => {
    const leakTokens = forbiddenPathTokens('main');

    const report = await getJson<{ generatingRunId: string | null }>(
      request,
      `/api/cases/${caseId}/report`
    );
    expect(report.generatingRunId).toBe(currentRunId);

    // Current report downloads resolve the proven generating run's own bytes.
    const currentDownloadRoutes = [
      { artifact: profile.currentReport.artifacts.report_markdown, route: 'markdown' },
      { artifact: profile.currentReport.artifacts.execution_manifest, route: 'manifest' },
    ];
    for (const { artifact, route } of currentDownloadRoutes) {
      const response = await request.get(`/api/cases/${caseId}/report/${route}`);
      const body = Buffer.from(await response.body());
      expectArtifactResponse(response, artifact, {
        body,
        forbiddenTokens: leakTokens,
        assertBodyHasNoPath: true,
      });
    }

    const currentDescriptorResponse = await request.get(
      `/api/cases/${caseId}/investigation-runs/${currentRunId}/artifacts`
    );
    expect(currentDescriptorResponse.status()).toBe(200);
    const currentDescriptors = (await currentDescriptorResponse.json()) as Array<
      Record<string, unknown>
    >;
    expect(currentDescriptors.map((item) => item.type).sort()).toEqual([
      'execution_manifest',
      'report_json',
      'report_markdown',
    ]);
    for (const descriptor of currentDescriptors) {
      expect(descriptor).not.toHaveProperty('path');
      expect(JSON.stringify(descriptor)).not.toContain('/tmp/');
    }

    // The current report JSON is an operator artifact (it carries stored case
    // detail), so only the transport and absolute-root rules are asserted here.
    const currentJson = profile.currentReport.artifacts.report_json;
    const currentJsonResponse = await getApiPath(
      request,
      artifactPath(caseId, currentRunId, currentJson.artifactId)
    );
    expectArtifactResponse(currentJsonResponse, currentJson, {
      body: Buffer.from(await currentJsonResponse.body()),
      forbiddenTokens: leakTokens,
      assertBodyHasNoPath: false,
    });

    // An older frozen run still has its own immutable bytes and descriptors.
    const frozenResponse = await request.get(
      `/api/cases/${caseId}/investigation-runs/${frozenRunId}/artifacts`
    );
    expect(frozenResponse.status()).toBe(200);
    const frozenDescriptors = (await frozenResponse.json()) as Array<
      Record<string, unknown>
    >;
    expect(frozenDescriptors).toHaveLength(3);
    for (const descriptor of frozenDescriptors) {
      expect(descriptor).not.toHaveProperty('path');
      expect(descriptor.downloadUrl).toBe(
        artifactPath(caseId, frozenRunId, String(descriptor.artifactId))
      );
    }
    for (const artifact of [
      profile.frozenReport.artifacts.report_markdown,
      profile.frozenReport.artifacts.execution_manifest,
    ]) {
      const response = await getApiPath(
        request,
        artifactPath(caseId, frozenRunId, artifact.artifactId)
      );
      expectArtifactResponse(response, artifact, {
        body: Buffer.from(await response.body()),
        forbiddenTokens: leakTokens,
        assertBodyHasNoPath: true,
      });
    }
    const frozenJson = profile.frozenReport.artifacts.report_json;
    const frozenJsonResponse = await getApiPath(
      request,
      artifactPath(caseId, frozenRunId, frozenJson.artifactId)
    );
    expectArtifactResponse(frozenJsonResponse, frozenJson, {
      body: Buffer.from(await frozenJsonResponse.body()),
      forbiddenTokens: leakTokens,
      assertBodyHasNoPath: false,
    });

    // Old and new reports are demonstrably distinct publications.
    expect(profile.frozenReport.markdownSha256).not.toBe(
      profile.currentReport.markdownSha256
    );
    expect(profile.frozenReport.markdownSha256).toBe(
      profile.initialRun.artifactMarkdownSha256
    );

    // A failed invocation published nothing: an existing run without eligible
    // reports is an empty descriptor list, never a neighbouring report.
    const failedArtifacts = await request.get(
      `/api/cases/${caseId}/investigation-runs/${profile.failedRun.id}/artifacts`
    );
    expect(failedArtifacts.status()).toBe(200);
    expect(await failedArtifacts.json()).toEqual([]);
  });

  test('current report provenance is labelled from the recorded run', async ({
    page,
  }) => {
    const audit = await startAudit(page, baseURL);
    await page.goto(`/cases/${caseId}/report`);
    await expect(page.getByTestId('report-content')).toBeVisible();

    const provenance = page.getByTestId('report-provenance');
    await expect(provenance).toBeVisible();
    await expect(provenance.getByTestId('report-generating-run')).toContainText(
      currentRunId.slice(0, 10)
    );
    await expect(provenance.getByTestId('report-published-at')).not.toHaveText(
      'not recorded'
    );
    await expect(provenance.getByTestId('report-read-at')).toContainText(
      'not the publication time'
    );
    await expect(provenance.getByTestId('report-analysis-counts')).toContainText(
      'valid'
    );
    await expect(
      provenance.getByTestId('report-newer-run-notice')
    ).toHaveCount(0);

    await audit.settle();
    expectGetOnly(audit);
    expectNoForeignNetwork(audit, 'a08 main current report');
    expectNoFixtureFallback(audit);
    expectFamilies(audit, [
      'GET /api/cases/:id',
      'GET /api/cases/:id/investigation-runs/:id/artifacts',
      'GET /api/cases/:id/investigation-runs?limit=50',
      'GET /api/cases/:id/report',
      'GET /api/cases/:id/run-history',
    ]);
  });

  test('a same-case frozen pin reads only its own artifacts', async ({ page }) => {
    const audit = await startAudit(page, baseURL);
    await page.goto(`/cases/${caseId}/report?reportRun=${frozenRunId}`);
    await expect(page.getByTestId('report-pinned-run')).toBeVisible();
    await expect(page.getByTestId('report-pinned-run-id')).toContainText(frozenRunId);
    await expect(page.getByTestId('report-artifact-list')).toBeVisible();
    await expect(page.getByTestId('report-artifact')).toHaveCount(3);

    await audit.settle();
    expectGetOnly(audit);
    expectNoForeignNetwork(audit, 'a08 main pinned report');
    expectNoFixtureFallback(audit);

    // The current report and the current run's artifacts are never read on the
    // frozen path; only the pinned run's own descriptors are.
    const paths = audit.api.map((entry) => entry.path);
    expect(paths).not.toContain(`/api/cases/${caseId}/report`);
    expect(paths).not.toContain(`/api/cases/${caseId}/run-history`);
    expect(
      paths.some(
        (path) =>
          path.includes(`/investigation-runs/${currentRunId}/artifacts`)
      )
    ).toBe(false);

    expectFamilies(audit, [
      'GET /api/cases/:id',
      'GET /api/cases/:id/investigation-runs/:id/artifacts',
    ]);
  });
});
