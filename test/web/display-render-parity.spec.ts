import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * Display settings are applied by two renderers: WebGL2 shaders and the CPU
 * fallback. Defaults are covered by the format matrix; this spec changes the
 * range, gamma and brightness the way a user or the Python API would, and
 * checks both renderers still paint the same picture for every format.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GOLDEN_PATH, RENDER_TOLERANCE, blockMeans } = require('../format-matrix-common.cjs');
const goldens = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, any>;

function disableGpu() {
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    return /webgl|webgpu/i.test(type) ? null : (getContext as any).call(this, type, ...rest);
  } as typeof getContext;
  const offscreen = globalThis.OffscreenCanvas?.prototype as any;
  if (offscreen) {
    const offscreenContext = offscreen.getContext;
    offscreen.getContext = function (this: unknown, type: string, ...rest: unknown[]) {
      return /webgl|webgpu/i.test(type) ? null : offscreenContext.call(this, type, ...rest);
    };
  }
  Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => undefined });
}

async function stableCapture(page: Page) {
  let summary = blockMeans((await automation(page, 'capture')).png);
  for (let attempt = 0; attempt < 8; attempt++) {
    await page.waitForTimeout(150);
    const next = blockMeans((await automation(page, 'capture')).png);
    if (JSON.stringify(next) === JSON.stringify(summary)) break;
    summary = next;
  }
  return summary;
}

test.describe('display settings paint the same on WebGL and the CPU', () => {
  test.describe.configure({ mode: 'parallel' });
  for (const file of Object.keys(goldens)) {
    test(path.basename(file), async ({ browser }) => {
      test.setTimeout(120_000);
      const row = goldens[file].decoded.region[0];
      const spread = Math.max(row.stdDev, Number.EPSILON);
      const variants: [string, Record<string, unknown>][] = [
        ['manual range', { normalization: { min: row.mean - spread, max: row.mean + spread, autoNormalize: false, gammaMode: false } }],
        ['gamma and brightness', { normalization: { min: row.min, max: row.max, autoNormalize: false, gammaMode: true }, gamma: { in: 1, out: 2.2 }, brightness: { offset: 0.5 } }],
        ['auto range with gamma and brightness', { normalization: { min: 0, max: 1, autoNormalize: true, gammaMode: false }, gamma: { in: 1, out: 2.2 }, brightness: { offset: -1 } }],
        ['manual range with gamma and brightness', { normalization: { min: row.mean - spread, max: row.mean + spread, autoNormalize: false, gammaMode: false }, gamma: { in: 2, out: 1 }, brightness: { offset: 0.5 } }],
        ['auto range', { normalization: { min: 0, max: 1, autoNormalize: true, gammaMode: false }, gamma: { in: 2.2, out: 2.2 }, brightness: { offset: 0 } }],
      ];
      const pages: Page[] = [];
      const problems: string[][] = [];
      for (const cpu of [false, true]) {
        const context = await browser.newContext();
        const page = await context.newPage();
        if (cpu) await page.addInitScript(disableGpu);
        await captureViewerMessages(page);
        problems.push(collectProblems(page));
        await openInViewer(page, file);
        pages.push(page);
      }
      for (const [name, settings] of variants) {
        const [gpu, cpu] = await Promise.all(pages.map(async page => {
          await automation(page, 'display', { settings });
          return stableCapture(page);
        }));
        expect([cpu.width, cpu.height], `${name}: size`).toEqual([gpu.width, gpu.height]);
        let worst = 0, at = -1;
        cpu.grid.forEach((value: number, i: number) => { const d = Math.abs(value - gpu.grid[i]); if (d > worst) { worst = d; at = i; } });
        expect(worst, `${name}: worst block difference at ${at} (gpu ${gpu.grid.slice(at - at % 4, at - at % 4 + 4)}, cpu ${cpu.grid.slice(at - at % 4, at - at % 4 + 4)})`).toBeLessThanOrEqual(RENDER_TOLERANCE);
      }
      expect(problems.flat(), 'no page or console errors').toEqual([]);
      await Promise.all(pages.map(page => page.context().close()));
    });
  }
});
