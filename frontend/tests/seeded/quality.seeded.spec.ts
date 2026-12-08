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
  type QualityProfile,
} from './support/journey';

/**
 * A08 seeded quality journey — degraded analysis disclosure and the withheld
 * publication policy over a real seeded case.
 *
 * `publishedRun` is a real invocation with mixed usable/unusable extraction; it
 * published a report with `analysis.coverage = partial`. `withheldRun` is a real
 * fresh recompute whose extraction produced no usable analysis; it ended
 * FAILED, published no snapshot/report and left the prior report in place.
 */

const profile = JOURNEY.profiles.quality as QualityProfile;
const caseId = profile.case.id;
const baseURL = process.env.A08_QUALITY_BASE_URL as string;
const publishedRunId = profile.publishedRun.id;
const withheldRunId = profile.withheldRun.id;

test.describe('A08 seeded quality journey', () => {
  test('degraded analysis is disclosed and the withheld run keeps the prior report', async ({
    page,
    request,
  }) => {
    const identity = identityFor('quality');
    expect(identity.caseId).toBe(caseId);
    expect(identity.reportGeneratingRunId).toBe(publishedRunId);

    // Recorded facts first, through the configured API base.
    expect(profile.publishedRun.analysisCoverage).toBe('partial');
    const report = await getJson<{
      generatingRunId: string | null;
      status: string;
      analysis: {
        coverage: string;
        notice: string | null;
        counts: Record<string, number>;
      } | null;
    }>(request, `/api/cases/${caseId}/report`);
    expect(report.generatingRunId).toBe(publishedRunId);
    expect(report.status).toBe('generated');
    expect(report.analysis?.coverage).toBe('partial');
    expect(report.analysis?.notice).toContain('Degraded analysis');
    expect(report.analysis?.counts.valid).toBe(2);
    expect(report.analysis?.counts.fallback).toBe(1);

    const withheld = await getJson<{
      status: string;
      resultSnapshotId: string | null;
      error: { reasonCode: string } | null;
      coverageDetails: {
        analysis: { coverage: string; withheld: boolean };
      };
    }>(
      request,
      `/api/cases/${caseId}/investigation-runs/${withheldRunId}`
    );
    expect(withheld.status).toBe('failed');
    expect(withheld.resultSnapshotId).toBeNull();
    expect(withheld.error?.reasonCode).toBe('no_usable_analysis');
    expect(withheld.coverageDetails.analysis.coverage).toBe('none');
    expect(withheld.coverageDetails.analysis.withheld).toBe(true);

    const withheldArtifacts = await request.get(
      `/api/cases/${caseId}/investigation-runs/${withheldRunId}/artifacts`
    );
    expect(withheldArtifacts.status()).toBe(200);
    expect(await withheldArtifacts.json()).toEqual([]);

    // Browser: the published report is labelled with the degraded coverage and
    // the newer failed attempt is announced without replacing it.
    const audit = await startAudit(page, baseURL);
    await page.goto(`/cases/${caseId}/report`);
    await expect(page.getByTestId('report-content')).toBeVisible();

    const provenance = page.getByTestId('report-provenance');
    await expect(provenance.getByTestId('report-generating-run')).toContainText(
      publishedRunId.slice(0, 10)
    );
    await expect(provenance.getByTestId('report-analysis')).toBeVisible();
    await expect(provenance.getByTestId('report-analysis')).toContainText(
      'Degraded'
    );
    await expect(provenance.getByTestId('report-analysis-counts')).toContainText(
      '2 valid'
    );
    await expect(provenance.getByTestId('report-analysis-counts')).toContainText(
      '1 fallback'
    );
    await expect(provenance.getByTestId('report-analysis-notice')).toContainText(
      'Degraded analysis'
    );
    await expect(provenance.getByTestId('report-analysis-unknown')).toHaveCount(0);

    const newer = provenance.getByTestId('report-newer-run-notice');
    await expect(newer).toBeVisible();
    await expect(newer).toContainText(withheldRunId.slice(0, 10));
    await expect(newer).toContainText('failed');
    await expect(newer).toContainText('still the one published by');

    await audit.settle();
    expectGetOnly(audit);
    expectNoForeignNetwork(audit, 'a08 quality report');
    expectNoFixtureFallback(audit);
    expectFamilies(audit, [
      'GET /api/cases/:id',
      'GET /api/cases/:id/investigation-runs/:id/artifacts',
      'GET /api/cases/:id/investigation-runs?limit=50',
      'GET /api/cases/:id/report',
      'GET /api/cases/:id/run-history',
    ]);
  });

  test('a run that published nothing never substitutes the current report', async ({
    page,
  }) => {
    const audit = await startAudit(page, baseURL);
    await page.goto(`/cases/${caseId}/report?reportRun=${withheldRunId}`);
    await expect(page.getByTestId('report-pinned-run')).toBeVisible();
    await expect(page.getByTestId('report-pinned-run-id')).toContainText(withheldRunId);
    await expect(
      page.getByTestId('report-state-run-no-report')
    ).toBeVisible();

    await audit.settle();
    expectGetOnly(audit);
    expectNoForeignNetwork(audit, 'a08 quality withheld pin');
    expectNoFixtureFallback(audit);

    const paths = audit.api.map((entry) => entry.path);
    expect(paths).not.toContain(`/api/cases/${caseId}/report`);
    expect(paths).not.toContain(`/api/cases/${caseId}/run-history`);
    expect(
      paths.some(
        (path) =>
          path.includes(`/investigation-runs/${publishedRunId}/artifacts`)
      )
    ).toBe(false);

    expectFamilies(audit, [
      'GET /api/cases/:id',
      'GET /api/cases/:id/investigation-runs/:id/artifacts',
    ]);
  });
});
