import { test, expect, type Page } from '@playwright/test';
import { CASE_ID, assertNoForeignNetwork, installApiMock } from './support/mock-api';
import {
  assertNoHorizontalOverflow,
  attachPageHygiene,
  captureCell,
  recordCell,
} from './support/page-hygiene';

/**
 * A04 — mobile Pipeline Monitor and reader quality.
 *
 * Proven in a real layout engine (so rectangles are measurable):
 *  1. stage targets never intersect at 320/375/768/1280 CSS px;
 *  2. every stage target stays inside its track (no clipping) and its own
 *     content is not clipped;
 *  3. the layout is a vertical stage list below 768 and a horizontal track at
 *     and above it, so the wide track only keeps targets that fit;
 *  4. focus + Enter reveals the right stage's recorded detail;
 *  5. the 200 % zoom approximation (640×400 CSS px) keeps the vertical list
 *     usable with no intersecting targets;
 *  6. the run-history scroll cue follows the narrow layout and older grouped
 *     runs page through the existing limit/offset API (the named, focusable
 *     region itself is asserted in RunHistoryTab.test.tsx).
 *
 * Every `/api/**` request is answered by the synthetic gate API; nothing
 * reaches a backend, port 8000 or the network.
 */

const LAYOUT_PROJECTS = [
  'chromium-375x812',
  'chromium-768x1024',
  'chromium-1280x800',
  'webkit-1280x800',
  'webkit-375x812',
];

/**
 * Tests that override the viewport to a fixed size measure the same layout in
 * every project, so they run once per engine instead of once per gate project.
 */
const OVERRIDE_VIEWPORT_PROJECTS = ['chromium-1280x800', 'webkit-1280x800'];

interface StageBox {
  stage: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  clippedX: boolean;
  clippedY: boolean;
}

async function readStageBoxes(page: Page): Promise<{
  boxes: StageBox[];
  track: { left: number; top: number; right: number; bottom: number } | null;
  card: { left: number; right: number } | null;
  order: string[];
}> {
  return page.evaluate(() => {
    const track = document.querySelector('.pipeline-flow-stages');
    const targets = Array.from(
      document.querySelectorAll<HTMLElement>('.pipeline-flow-stage-target')
    );
    const boxes = targets.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        stage: element.getAttribute('data-stage') ?? '',
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        // Content larger than the target itself would be clipped.
        clippedX: element.scrollWidth > element.clientWidth + 1,
        clippedY: element.scrollHeight > element.clientHeight + 1,
      };
    });
    const trackRect = track ? track.getBoundingClientRect() : null;
    const card = document.querySelector('.pipeline-flow-card')?.getBoundingClientRect() ?? null;
    return {
      boxes,
      track: trackRect
        ? {
            left: trackRect.left,
            top: trackRect.top,
            right: trackRect.right,
            bottom: trackRect.bottom,
          }
        : null,
      card: card ? { left: card.left, right: card.right } : null,
      order: boxes.map((box) => box.stage),
    };
  });
}

/** No two stage targets may overlap, in either layout. */
function assertNoIntersection(boxes: StageBox[], label: string) {
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      expect(
        overlapX > 0.5 && overlapY > 0.5,
        `${label}: stage targets ${a.stage} and ${b.stage} intersect ` +
          `(${JSON.stringify(a)} vs ${JSON.stringify(b)})`
      ).toBe(false);
    }
  }
}

function assertInsideTrack(
  boxes: StageBox[],
  track: { left: number; top: number; right: number; bottom: number } | null,
  label: string
) {
  expect(track, `${label}: stage track missing`).not.toBeNull();
  if (!track) return;
  for (const box of boxes) {
    expect(box.left, `${label}: ${box.stage} clipped left`).toBeGreaterThanOrEqual(
      track.left - 1
    );
    expect(box.right, `${label}: ${box.stage} clipped right`).toBeLessThanOrEqual(
      track.right + 1
    );
    expect(box.top, `${label}: ${box.stage} clipped top`).toBeGreaterThanOrEqual(
      track.top - 1
    );
    expect(box.bottom, `${label}: ${box.stage} clipped bottom`).toBeLessThanOrEqual(
      track.bottom + 1
    );
    expect(box.clippedX, `${label}: ${box.stage} content clipped horizontally`).toBe(false);
    expect(box.clippedY, `${label}: ${box.stage} content clipped vertically`).toBe(false);
  }
}

async function openPipeline(page: Page) {
  await page.goto(`/cases/${CASE_ID}/pipeline`);
  await expect(page.getByRole('heading', { name: 'Pipeline Monitor' })).toBeVisible();
  await expect(page.locator('.pipeline-flow-stage-target')).toHaveCount(7);
}

test.describe('A04 pipeline stage targets at the gate viewports', () => {
  test('stage targets never intersect and are never clipped', async ({ page }, testInfo) => {
    test.skip(
      !LAYOUT_PROJECTS.includes(testInfo.project.name),
      'stage geometry is recorded on the installed gate engines'
    );
    const hygiene = attachPageHygiene(page);
    await installApiMock(page);
    await openPipeline(page);

    const { boxes, track, order } = await readStageBoxes(page);
    const viewport = page.viewportSize();

    expect(order).toEqual([
      'BOOTSTRAP',
      'RETRIEVE',
      'TRIAGE',
      'INVESTIGATE',
      'ARBITRATE',
      'REPORT',
      'REVIEW',
    ]);
    assertNoIntersection(boxes, `${testInfo.project.name} stage targets`);
    assertInsideTrack(boxes, track, `${testInfo.project.name} stage targets`);

    // A comfortable target: at least 44 CSS px tall in either layout.
    for (const box of boxes) {
      expect(
        box.height,
        `${testInfo.project.name}: ${box.stage} target height ${box.height}px`
      ).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThan(0);
    }

    if (viewport && viewport.width < 768) {
      // Narrow: a vertical list, one stage per row, in configured order.
      for (let index = 1; index < boxes.length; index += 1) {
        expect(
          boxes[index].top,
          `${testInfo.project.name}: ${boxes[index].stage} is not below ${boxes[index - 1].stage}`
        ).toBeGreaterThanOrEqual(boxes[index - 1].bottom - 0.5);
        expect(
          Math.abs(boxes[index].left - boxes[index - 1].left),
          `${testInfo.project.name}: vertical rows are not aligned`
        ).toBeLessThanOrEqual(1);
      }
    } else {
      // Wide: a single horizontal track where all targets fit side by side.
      for (let index = 1; index < boxes.length; index += 1) {
        expect(
          boxes[index].left,
          `${testInfo.project.name}: ${boxes[index].stage} is not after ${boxes[index - 1].stage}`
        ).toBeGreaterThanOrEqual(boxes[index - 1].right - 0.5);
      }
    }

    hygiene.assertClean(`a04-stage-geometry-${testInfo.project.name}`);
    const overflow = await assertNoHorizontalOverflow(
      page,
      `a04-stage-geometry-${testInfo.project.name}`
    );
    await captureCell(page, testInfo.project.name, 'a04-stage-geometry');
    recordCell({
      cell: 'a04-stage-geometry',
      project: testInfo.project.name,
      suite: 'a04',
      marker: `${boxes.length} stage targets, no intersection, ${order.join(' > ')}`,
      overflow,
      transportStatusLines: hygiene.transportStatusLines,
      appConsoleErrors: hygiene.consoleErrors,
      pageErrors: hygiene.pageErrors,
    });

    // 200 % zoom approximation: half the CSS px of a 1280 desktop. The stage
    // list must stay vertical, separated and unclipped at 640x400.
    await page.setViewportSize({ width: 640, height: 400 });
    await expect
      .poll(async () => {
        const reading = await readStageBoxes(page);
        return (
          reading.boxes.length === 7 &&
          reading.boxes.every(
            (box, index) =>
              index === 0 || box.top >= reading.boxes[index - 1].bottom - 0.5
          )
        );
      })
      .toBe(true);
    expect(page.viewportSize()?.width).toBe(640);
    const zoomed = await readStageBoxes(page);
    assertNoIntersection(zoomed.boxes, 'zoom stage targets');
    assertInsideTrack(zoomed.boxes, zoomed.track, 'zoom stage targets');
    for (const box of zoomed.boxes) {
      expect(box.height, `zoom: ${box.stage} target height`).toBeGreaterThanOrEqual(44);
    }
    await captureCell(page, testInfo.project.name, 'a04-zoom-stage-list');
  });

  test('focus plus Enter reveals the recorded detail for that stage', async ({ page }, testInfo) => {
    test.skip(
      !LAYOUT_PROJECTS.includes(testInfo.project.name),
      'keyboard stage activation is recorded on the installed gate engines'
    );
    const hygiene = attachPageHygiene(page);
    await installApiMock(page);
    await openPipeline(page);

    const investigate = page.locator('.pipeline-flow-stage-target[data-stage="INVESTIGATE"]');
    await investigate.focus();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-stage') ?? ''))
      .toBe('INVESTIGATE');

    await page.keyboard.press('Enter');

    await expect(investigate).toHaveAttribute('aria-pressed', 'true');
    await expect(
      page.getByRole('heading', { name: 'INVESTIGATE stage attempts' })
    ).toBeVisible();
    // The neighbouring stage is not selected by the same activation.
    await expect(
      page.locator('.pipeline-flow-stage-target[data-stage="TRIAGE"]')
    ).toHaveAttribute('aria-pressed', 'false');

    hygiene.assertClean(`a04-stage-keyboard-${testInfo.project.name}`);
    await captureCell(page, testInfo.project.name, 'a04-stage-keyboard');
  });
});

/**
 * Realistic long recorded values: the widest recorded model name and a long
 * message. The stage target and the selected detail must still fit.
 */
const LONG_MODEL =
  'gate-provider/article-extractor-v4-mini-long-context-2026-03-build';
const LONG_MESSAGE =
  'Extraction could not be completed for this article because the provider returned no usable '
  + 'passage for the requested quote window; the recorded attempt keeps the raw reason.';

test.describe('A04 long recorded labels', () => {
  test('a selected stage with long recorded values keeps its text unclipped', async (
    { page },
    testInfo
  ) => {
    test.skip(
      !LAYOUT_PROJECTS.includes(testInfo.project.name),
      'long-label layout is recorded on the installed gate engines'
    );
    await installApiMock(page, {
      overrides: {
        runHistory: {
          body: [
            {
              id: 'stage-run-long-1',
              stage: 'INVESTIGATE',
              model: LONG_MODEL,
              durationMs: 0,
              status: 'error',
              fallbackCount: 2,
              parseFailureCount: 0,
              timestamp: '2026-03-19T09:58:00Z',
              message: LONG_MESSAGE,
            },
          ],
        },
      },
    });
    await openPipeline(page);

    const investigate = page.locator('.pipeline-flow-stage-target[data-stage="INVESTIGATE"]');
    await investigate.click();
    const details = page.locator('.pipeline-flow-details');
    await expect(details).toBeVisible();

    const reading = await page.evaluate(() => {
      const viewportWidth = window.innerWidth;
      const elements = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.pipeline-flow-stage-target, .pipeline-flow-attempt, .pipeline-flow-details'
        )
      );
      return elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          className: element.className,
          left: rect.left,
          right: rect.right,
          clippedX: element.scrollWidth > element.clientWidth + 1,
          viewportWidth,
        };
      });
    });

    for (const element of reading) {
      expect(element.left, `${element.className} starts left of the viewport`).toBeGreaterThanOrEqual(
        -1
      );
      expect(
        element.right,
        `${element.className} right=${element.right} exceeds viewport ${element.viewportWidth}`
      ).toBeLessThanOrEqual(element.viewportWidth + 1);
      expect(element.clippedX, `${element.className} clips its own text`).toBe(false);
    }

    // The long message is a detail, and the recorded zero duration is data.
    await expect(
      page.locator('.pipeline-flow-attempt').first().locator('[data-attempt-detail]')
    ).toContainText(/no usable passage/);
    await expect(
      page.locator('.pipeline-flow-attempt').first().locator('[data-attempt-duration-kind="zero"]')
    ).toContainText('0.00s');
    await expect(
      page.locator('.pipeline-flow-attempt').first().locator('[data-attempt-status]')
    ).toContainText('Error');
  });
});

test.describe('A04 narrow layout', () => {
  test.use({ viewport: { width: 320, height: 640 } });

  test('320px keeps the stage list vertical with separated targets', async ({ page }, testInfo) => {
    test.skip(
      !OVERRIDE_VIEWPORT_PROJECTS.includes(testInfo.project.name),
      'the fixed 320px viewport is measured once per installed engine'
    );
    const hygiene = attachPageHygiene(page);
    await installApiMock(page);
    await openPipeline(page);

    // The 320px viewport must really be 320 CSS px, not the project default.
    expect(page.viewportSize()?.width).toBe(320);

    const { boxes, track } = await readStageBoxes(page);
    assertNoIntersection(boxes, '320px stage targets');
    assertInsideTrack(boxes, track, '320px stage targets');

    for (let index = 1; index < boxes.length; index += 1) {
      expect(boxes[index].top).toBeGreaterThanOrEqual(boxes[index - 1].bottom - 0.5);
    }

    hygiene.assertClean('a04-320-stage-list');
    const overflow = await assertNoHorizontalOverflow(page, 'a04-320-stage-list');
    await captureCell(page, testInfo.project.name, 'a04-320-stage-list');
    recordCell({
      cell: 'a04-320-stage-list',
      project: testInfo.project.name,
      suite: 'a04',
      marker: `${boxes.length} vertical stage rows at 320px, no intersection`,
      overflow,
      transportStatusLines: hygiene.transportStatusLines,
      appConsoleErrors: hygiene.consoleErrors,
      pageErrors: hygiene.pageErrors,
    });
  });
});

test.describe('A04 run-history reader', () => {
  test('narrow readers get a visible scroll cue and exact machine time', async (
    { page },
    testInfo
  ) => {
    test.skip(
      !LAYOUT_PROJECTS.includes(testInfo.project.name),
      'run-history reading is recorded on the installed gate engines'
    );
    const hygiene = attachPageHygiene(page);
    await installApiMock(page);
    await page.goto(`/cases/${CASE_ID}/run-history`);
    await expect(page.getByRole('heading', { name: 'Pipeline Execution History' })).toBeVisible();

    // The region's role/aria-label/tabindex are proven in RunHistoryTab.test.tsx;
    // the browser gate owns the width-dependent cue visibility and machine time.
    const cue = page.locator('[data-scroll-cue="stage-attempts"]');
    const viewport = page.viewportSize();
    if (viewport && viewport.width < 768) {
      await expect(cue).toBeVisible();
      await expect(cue).toContainText(/scroll/i);
    } else {
      await expect(cue).toBeHidden();
    }

    // Exact machine time is present and readable.
    const time = page.locator('[data-scroll-region="stage-attempts"] time').first();
    await expect(time).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);

    hygiene.assertClean(`a04-run-history-${testInfo.project.name}`);
    await captureCell(page, testInfo.project.name, 'a04-run-history');
  });

  test('older grouped runs page through the existing limit/offset API', async (
    { page },
    testInfo
  ) => {
    test.skip(
      !LAYOUT_PROJECTS.includes(testInfo.project.name),
      'run-history pagination is recorded on the installed gate engines'
    );
    await installApiMock(page);

    const TOTAL = 60;
    const requested: string[] = [];
    // Spec-local override: answer the real offset/limit the reader sends, so a
    // page change is proven by the response it renders, not by a static body.
    await page.route(/\/api\/cases\/[^/]+\/investigation-runs(\?.*)?$/, async (route) => {
      const url = new URL(route.request().url());
      requested.push(url.search);
      const offset = Number(url.searchParams.get('offset') ?? '0');
      const limit = Number(url.searchParams.get('limit') ?? '25');
      const count = Math.max(0, Math.min(limit, TOTAL - offset));
      const items = Array.from({ length: count }, (_, index) => {
        const sequence = TOTAL - offset - index;
        return {
          id: `grouped-${sequence}`,
          caseId: CASE_ID,
          sequence,
          trigger: sequence === 1 ? 'initial' : 'rerun',
          requestedStartStage: 'retrieve',
          status: 'succeeded',
          coverage: 'complete_requested_scope',
          startedAt: '2026-03-19T09:00:00Z',
          completedAt: '2026-03-19T09:30:00Z',
          predecessorRunId: sequence > 1 ? `grouped-${sequence - 1}` : null,
          baselineSnapshotId: null,
          resultSnapshotId: `snap-${sequence}`,
          snapshotId: `snap-${sequence}`,
          errorMessage: null,
        };
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items,
          total: TOTAL,
          limit,
          offset,
          hasMore: offset + limit < TOTAL,
        }),
      });
    });

    await page.goto(`/cases/${CASE_ID}/run-history`);
    await expect(page.getByText(/Showing grouped runs 1–25 of 60/i)).toBeVisible();
    expect(requested[0]).toContain('limit=25');
    expect(requested[0]).toContain('offset=0');

    await page.getByRole('button', { name: /next page of grouped runs/i }).click();
    await expect(page.getByText(/Showing grouped runs 26–50 of 60/i)).toBeVisible();
    expect(requested.some((search) => search.includes('offset=25'))).toBe(true);

    // Sequence order is deterministic: page two is 35, 34, … down to 11.
    const sequences = await page
      .locator('[data-grouped-sequence]')
      .evaluateAll((elements) =>
        elements.map((element) => Number(element.getAttribute('data-grouped-sequence')))
      );
    expect(sequences[0]).toBe(35);
    expect(sequences[sequences.length - 1]).toBe(11);
    expect(sequences).toEqual([...sequences].sort((a, b) => b - a));

    await captureCell(page, testInfo.project.name, 'a04-run-history-pagination');
  });
});

test.describe('A04 launch guide', () => {
  test('clipboard denial selects the exact command for manual copying and states the next action', async (
    { page },
    testInfo
  ) => {
    test.skip(
      !LAYOUT_PROJECTS.includes(testInfo.project.name),
      'launch-guide interaction is recorded on the installed gate engines'
    );
    const hygiene = attachPageHygiene(page);
    const session = await installApiMock(page);

    // Force clipboard denial so the manual-selection fallback is what is asserted,
    // never the happy-path copy this browser may or may not allow.
    await page.addInitScript(() => {
      try {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          get: () => undefined,
        });
      } catch {
        const clipboard = navigator.clipboard;
        if (clipboard) {
          Object.defineProperty(clipboard, 'writeText', {
            configurable: true,
            value: () => Promise.reject(new Error('clipboard denied')),
          });
        }
      }
    });

    await page.goto('/cases/new');
    await expect(page.getByRole('heading', { name: 'Operator Launch Guide' })).toBeVisible();

    const command = 'uv run triangulate fetch-topic "Gaza ceasefire negotiations"';
    const copyButton = page.getByRole('button', { name: `Copy command: ${command}` });
    await copyButton.click();

    const status = page.getByRole('status').filter({ hasText: /Clipboard unavailable/ });
    await expect(status).toBeVisible();
    await expect(status).toContainText(/press Ctrl\+C/);
    // Feedback never claims a copy that did not happen.
    await expect(page.getByRole('status').filter({ hasText: /Copied the exact command/ })).toHaveCount(0);
    await expect(copyButton).toHaveText('Copy command');
    // The exact command text is selected for manual copying.
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
    expect(selected).toBe(command);

    await expect(page.getByTestId('operator-next-action')).toContainText(/Case Explorer/i);
    const explorer = page.getByRole('link', { name: /Open Case Explorer/i });
    await expect(explorer).toHaveAttribute('href', '/cases');

    // The guide adds no browser action that could trigger a pipeline.
    const posts = session.audit.filter((entry) => entry.method !== 'GET');
    expect(posts).toEqual([]);

    hygiene.assertClean('a04-launch-guide');
    assertNoForeignNetwork(session, 'a04-launch-guide');
    await captureCell(page, testInfo.project.name, 'a04-launch-guide');
  });
});
