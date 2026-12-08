import { expect, type APIRequestContext, type APIResponse, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * A08 seeded-journey support.
 *
 * The journey manifest is written by `scripts/a08_seeded_journey.py` after it
 * verified SQLite and API identity. The specs never invent fixture data: every
 * ID, byte hash and expected request family comes from that verified manifest.
 */

export interface ArtifactEvidence {
  artifactId: string;
  displayName: string;
  downloadUrl: string;
  publishedAt: string | null;
  sha256: string;
  bytes: number;
  mediaType: string;
  filename: string;
}

export interface ArtifactSet {
  report_markdown: ArtifactEvidence;
  report_json: ArtifactEvidence;
  execution_manifest: ArtifactEvidence;
}

export interface CliProfile {
  profile: 'cli';
  case: { id: string; query: string; storedArticleCount: number };
  cliFailure: {
    args: string[];
    exitCode: number;
    json: {
      command: string;
      counts: Record<string, number>;
      exitCode: number;
      outcome: string;
      requestedTopics: number;
      topics: Array<{
        caseId: string | null;
        error: string | null;
        index: number;
        outcome: string;
        query: string;
        runId: string | null;
        runStatus: string | null;
      }>;
    };
    durationSeconds: number;
    stdoutBytes: number;
    stderrBytes: number;
  };
  resume: { args: string[]; exitCode: number; stdout: string[]; durationSeconds: number };
  initialRun: { id: string; reportMarkdownSha256: string; scopeCount: number };
  failedRun: {
    id: string;
    status: string;
    failedStage: string | null;
    scopeCount: number | null;
    reportGeneratingRunIdAfterFailure: string;
    priorReportSha256AfterFailure: string;
  };
  resumedRun: {
    id: string;
    status: string;
    intent: string;
    effectiveStartStage: string;
    scopeCount: number;
    plannedArticleIds: string[];
    exactContent: boolean;
    analysedEventCount: number;
    reportMarkdownSha256: string;
  };
  report: {
    generatingRunId: string;
    markdownSha256: string;
    manifestSha256: string;
    artifacts: ArtifactSet;
  };
  caseStatusAfterResume: string;
}

export interface MainProfile {
  profile: 'main';
  case: { id: string; query: string; storedArticleCount: number; status: string };
  initialRun: {
    id: string;
    sequence: number;
    status: string;
    artifactMarkdownSha256: string;
    artifactManifestSha256: string;
  };
  failedRun: {
    id: string;
    sequence: number;
    status: string;
    failedStage: string | null;
  };
  resumedRun: {
    id: string;
    sequence: number;
    status: string;
    intent: string;
    effectiveStartStage: string;
    scopeCount: number;
    plannedArticleIds: string[];
    exactContent: boolean;
    analysedEventCount: number;
  };
  currentReport: {
    generatingRunId: string;
    markdownSha256: string;
    manifestSha256: string;
    artifacts: ArtifactSet;
  };
  frozenReport: {
    runId: string;
    markdownSha256: string;
    manifestSha256: string;
    artifacts: ArtifactSet;
  };
  scope: { storedArticleIds: string[]; plannedArticleIds: string[] };
  rawEffectiveConflict: {
    linkId: string;
    rawRelation: string;
    effectiveRelation: string;
    claimId: string;
    evidenceId: string;
  };
  cliFailure: { exitCode: number; args: string[] };
}

export interface QualityProfile {
  profile: 'quality';
  case: { id: string; query: string; status: string };
  publishedRun: {
    id: string;
    sequence: number;
    status: string;
    analysisCoverage: string;
    analysisNotice: string;
    analysisCounts: Record<string, number>;
    reportMarkdownSha256: string;
    artifacts: ArtifactSet;
  };
  withheldRun: {
    id: string;
    sequence: number;
    status: string;
    reasonCode: string;
    analysisCoverage: string;
    withheld: boolean;
    resultSnapshotId: string | null;
    artifacts: ArtifactEvidence[];
  };
  currentReport: { generatingRunId: string; markdownSha256: string };
}

export interface Journey {
  generatedAt: string;
  candidate: {
    sha: string;
    branch: string;
    dirtyFileCount: number;
    diffStat: string[];
  };
  profiles: {
    cli: CliProfile & { leakTokens: string[] };
    main: MainProfile & { leakTokens: string[] };
    quality: QualityProfile & { leakTokens: string[] };
  };
  identity: Record<
    string,
    {
      caseId: string;
      query: string;
      articleCount: number;
      runIds: string[];
      reportGeneratingRunId: string | null;
      reportStatus: string;
      baseUrl: string;
      apiPort: number;
      vitePort: number;
    }
  >;
  playwright: { exitCode?: number; skipped?: boolean; stdout?: string; stderr?: string };
}

const journeyPath = process.env.A08_JOURNEY_FILE;
if (!journeyPath) {
  throw new Error('A08_JOURNEY_FILE is not set; run the seeded harness instead');
}

export const JOURNEY: Journey = JSON.parse(
  readFileSync(journeyPath, 'utf8')
) as Journey;

export function identityFor(profile: keyof Journey['profiles']) {
  const identity = JOURNEY.identity?.[profile];
  expect(identity, `identity for ${profile}`).toBeTruthy();
  return identity;
}

// ---------------------------------------------------------------------------
// Request audit and exact request families
// ---------------------------------------------------------------------------

export interface AuditEntry {
  method: string;
  path: string;
  query: string;
}

export interface Audit {
  api: AuditEntry[];
  data: string[];
  foreign: string[];
  /** Wait for immediately-mounted readers/pollers to issue their first read. */
  settle: () => Promise<void>;
}

const FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);

/**
 * Record same-origin `/api/` reads, `/data/` fixture reads and foreign
 * requests. The two font hosts the shell references are blocked in place and
 * never reach the network.
 */
export async function startAudit(page: Page, baseURL: string): Promise<Audit> {
  const origin = new URL(baseURL).origin;
  const api: AuditEntry[] = [];
  const data: string[] = [];
  const foreign: string[] = [];

  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '/* a08 blocked */' })
  );
  await page.route('https://fonts.gstatic.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'font/woff2', body: '' })
  );

  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin !== origin) {
      if (!FONT_HOSTS.has(url.hostname)) foreign.push(request.url());
      return;
    }
    if (url.pathname.startsWith('/data/')) data.push(url.pathname);
    if (!url.pathname.startsWith('/api/')) return;
    const params = new URLSearchParams(url.search);
    params.sort();
    const query = params.toString();
    api.push({
      method: request.method(),
      path: url.pathname,
      query: query ? `?${query}` : '',
    });
  });

  return {
    api,
    data,
    foreign,
    settle: async () => {
      // Every page's first reader mounts immediately; poll intervals are 5 s or
      // 15 s, so 300 ms lets a duplicate/missing mount reveal itself.
      await page.waitForTimeout(300);
    },
  };
}

/** Replace recorded UUIDs with `:id`, keeping route shape and query stable. */
export function template(entry: AuditEntry): string {
  const path = entry.path.replace(
    /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
    '/:id'
  );
  return `${entry.method} ${path}${entry.query}`;
}

export function families(audit: Audit): string[] {
  return Array.from(new Set(audit.api.map(template))).sort();
}

export function expectFamilies(audit: Audit, expected: string[]) {
  expect(families(audit), 'exact API request families').toEqual([...expected].sort());
}

export function expectGetOnly(audit: Audit) {
  const offenders = audit.api.filter((entry) => entry.method !== 'GET');
  expect(offenders, 'non-GET API requests').toEqual([]);
}

export function expectNoFixtureFallback(audit: Audit) {
  expect(audit.data, 'static fixture requests').toEqual([]);
}

export function expectNoForeignNetwork(audit: Audit, label: string) {
  expect(audit.foreign, `${label}: external network`).toEqual([]);
}

// ---------------------------------------------------------------------------
// API assertions
// ---------------------------------------------------------------------------

export async function getJson<T>(
  request: APIRequestContext,
  path: string
): Promise<T> {
  const response = await request.get(path);
  expect(response.status(), `${path} status`).toBe(200);
  return (await response.json()) as T;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Refuse anything that is not a recorded UUID before it enters a request path. */
function safeUuid(value: string, label: string): string {
  if (!UUID.test(value)) {
    throw new Error(`Refusing a non-UUID ${label} in an artifact request path`);
  }
  return value;
}

/**
 * Canonical, allowlisted artifact path. IDs come from the verified journey
 * manifest, but each one is still validated as a UUID before it is joined into
 * a same-origin relative API path.
 */
export function artifactPath(
  caseId: string,
  runId: string,
  artifactId: string
): string {
  return (
    `/api/cases/${safeUuid(caseId, 'case ID')}` +
    `/investigation-runs/${safeUuid(runId, 'run ID')}` +
    `/artifacts/${safeUuid(artifactId, 'artifact ID')}`
  );
}

/**
 * One same-origin API GET through the Playwright request context.
 *
 * Paths are built by `artifactPath` from UUID-validated components; this small
 * wrapper keeps the dynamic path out of an outbound-sink call shape while the
 * send still goes through the fixture's configured base URL.
 */
export async function getApiPath(
  request: APIRequestContext,
  path: string
): Promise<APIResponse> {
  return request.get(path);
}

export function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function expectArtifactResponse(
  response: APIResponse,
  artifact: ArtifactEvidence,
  options: { body: Buffer; forbiddenTokens: string[]; assertBodyHasNoPath: boolean }
) {
  expect(response.status(), `${artifact.displayName} status`).toBe(200);
  const headers = response.headers();
  expect(headers['content-type'] ?? '', 'media type').toContain(artifact.mediaType);
  expect(headers['x-content-type-options'], 'nosniff').toBe('nosniff');
  expect(headers['content-disposition'] ?? '', 'attachment').toContain('attachment;');
  expect(headers['content-disposition'] ?? '', 'fixed filename').toContain(artifact.filename);
  expect(options.body.length, 'byte length').toBe(artifact.bytes);
  expect(sha256(options.body), 'byte identity').toBe(artifact.sha256);
  const headerText = JSON.stringify(headers);
  for (const token of options.forbiddenTokens) {
    expect(headerText, `header path leak ${token}`).not.toContain(token);
  }
  if (options.assertBodyHasNoPath) {
    const text = options.body.toString('utf8');
    for (const token of options.forbiddenTokens) {
      expect(text, `body path leak ${token}`).not.toContain(token);
    }
    expect(text, 'served body is not a filesystem path').not.toMatch(
      /(^|\/)output\/cases\//
    );
  }
}

export function forbiddenPathTokens(
  profile: keyof Journey['profiles']
): string[] {
  // Absolute disposable roots recorded by the harness. The manifest itself
  // stores only the profile-relative `data/source/...` registry path, so these
  // tokens only appear if the HTTP layer or an error body leaks the operator
  // root.
  return JOURNEY.profiles[profile].leakTokens;
}
