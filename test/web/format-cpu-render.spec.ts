import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * The viewer paints with WebGL2 (and WebGPU where available) but must look the
 * same without a GPU context: remote desktops, blocklisted drivers and some
 * VS Code configurations only get the CPU renderer. Open every format-matrix
 * file with WebGL and WebGPU unavailable and compare with the same goldens as
 * the GPU path, so the two renderers cannot drift apart (as EXR alpha once did).
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GOLDEN_PATH, blockMeans, compare } = require('../format-matrix-common.cjs');
const goldens = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, any>;

test.describe('format matrix without a GPU context', () => {
  test.describe.configure({ mode: 'parallel' });
  for (const file of Object.keys(goldens)) {
    test(`${path.basename(file)} renders the same on the CPU`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.addInitScript(() => {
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
      });
      await captureViewerMessages(page);
      const problems = collectProblems(page);
      const { inspect } = await openInViewer(page, file);
      const golden = goldens[file];
      const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
      let summary = blockMeans((await automation(page, 'capture')).png);
      for (let attempt = 0; attempt < 5; attempt++) {
        await page.waitForTimeout(150);
        const next = blockMeans((await automation(page, 'capture')).png);
        if (JSON.stringify(next) === JSON.stringify(summary)) break;
        summary = next;
      }
      expect(compare(golden, inspect, region.rows, summary)).toEqual([]);
      expect(problems, 'no page or console errors').toEqual([]);
    });
  }
});
