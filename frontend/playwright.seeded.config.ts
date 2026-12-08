import { defineConfig, devices } from '@playwright/test';

/**
 * A08 seeded journey — the local/disposable browser suite.
 *
 * This is **not** a CI workflow and **not** a CI-only configuration. The
 * FastAPI and Vite processes are started by
 * `scripts/a08_seeded_journey.py` on freely chosen loopback ports; this config
 * only reads the per-profile origins that script exports. There is no
 * `webServer` here because the harness owns and stops those processes.
 *
 * The application is started with `VITE_API_BASE_URL` set to its own Vite
 * origin, so every read goes through the configured API base (Vite's proxy)
 * and the bundled static-fixture fallback is disabled.
 *
 * Missing profile origins are a hard error: silently falling back to another
 * server would let the journey assert data it did not seed.
 */

const ARTIFACT_ROOT =
  process.env.A08_PLAYWRIGHT_OUTPUT ?? '/tmp/a08-seeded-playwright';

function baseUrlFor(profile: string): string {
  const key = `A08_${profile.toUpperCase()}_BASE_URL`;
  const value = process.env[key];
  if (!value) {
    throw new Error(
      `A08 configuration is missing ${key}. Start the seeded harness ` +
        '(`uv run python scripts/a08_seeded_journey.py run ...`) instead of ' +
        'running this config directly.'
    );
  }
  return value;
}

const chromeUse = {
  ...devices['Desktop Chrome'],
  // The installed Playwright chromium build does not match this release's
  // revision, so the installed Chrome channel is used (as in the refinement gate).
  channel: 'chrome' as const,
  viewport: { width: 1280, height: 800 },
};

export default defineConfig({
  testDir: './tests/seeded',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['json', { outputFile: `${ARTIFACT_ROOT}/report.json` }],
  ],
  outputDir: `${ARTIFACT_ROOT}/artifacts`,
  use: {
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [
    {
      name: 'seeded-cli',
      testMatch: /cli\.seeded\.spec\.ts/,
      use: { ...chromeUse, baseURL: baseUrlFor('cli') },
    },
    {
      name: 'seeded-main',
      testMatch: /main\.seeded\.spec\.ts/,
      use: { ...chromeUse, baseURL: baseUrlFor('main') },
    },
    {
      name: 'seeded-quality',
      testMatch: /quality\.seeded\.spec\.ts/,
      use: { ...chromeUse, baseURL: baseUrlFor('quality') },
    },
  ],
});
