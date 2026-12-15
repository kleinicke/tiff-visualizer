import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * Without a GPU, Chromium draws WebGL with a CPU rasterizer (SwiftShader), and
 * pushing every pixel through it is 2-3x slower than the viewer's own CPU
 * renderer. A person therefore gets the CPU renderer there, with the same
 * picture; automated browsers keep WebGL so the shaders stay under test on CI
 * machines, which have no GPU either. This spec pins both halves.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GOLDEN_PATH, blockMeans, compare } = require('../format-matrix-common.cjs');
const goldens = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, any>;

const FILES = [
  'test-samples/zstd_ref_f32.tif',
  'test-samples/bigtiff_u16.tif',
  'test-samples/pfm_color.pfm',
  'test-samples/npy_f32_gray.npy',
  'test-samples/png_u16_gray.png',
];

function softwareWebGL(page: Page) {
  return page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const name = gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : '';
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return /swiftshader|llvmpipe|softpipe/i.test(name);
  });
}

/** A canvas that already has a WebGL context cannot hand out a 2D one. */
function imageCanvasIs2d(page: Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('body > canvas:not(.measure-overlay)');
    return !!canvas?.getContext('2d');
  });
}

async function stableCapture(page: Page) {
  let summary = blockMeans((await automation(page, 'capture')).png);
  for (let attempt = 0; attempt < 5; attempt++) {
    await page.waitForTimeout(150);
    const next = blockMeans((await automation(page, 'capture')).png);
    if (JSON.stringify(next) === JSON.stringify(summary)) break;
    summary = next;
  }
  return summary;
}

test.describe('software-rendered WebGL', () => {
  test.describe.configure({ mode: 'parallel' });
  for (const file of FILES) {
    test(`${path.basename(file)} is drawn on the CPU for a person, with the same picture`, async ({ page }) => {
      test.setTimeout(90_000);
      // What a person's browser reports; Playwright sets it to true.
      await page.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'webdriver', { configurable: true, get: () => false });
      });
      await captureViewerMessages(page);
      const problems = collectProblems(page);
      const { inspect } = await openInViewer(page, file);
      test.skip(!await softwareWebGL(page), 'This machine draws WebGL on a GPU');
      expect(await imageCanvasIs2d(page), 'the image canvas is a 2D canvas').toBe(true);

      const golden = goldens[file];
      const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
      expect(compare(golden, inspect, region.rows, await stableCapture(page))).toEqual([]);

      // A display change must stay on the CPU renderer rather than retry WebGL.
      await automation(page, 'display', { settings: { gamma: { in: 2.2, out: 1.8 } } });
      await stableCapture(page);
      expect(await imageCanvasIs2d(page), 'still a 2D canvas after a display change').toBe(true);
      expect(problems, 'no page or console errors').toEqual([]);
    });
  }

  test('an automated browser keeps the WebGL renderer', async ({ page }) => {
    await captureViewerMessages(page);
    await openInViewer(page, 'test-samples/zstd_ref_f32.tif');
    test.skip(!await softwareWebGL(page), 'This machine draws WebGL on a GPU');
    expect(await imageCanvasIs2d(page), 'the image canvas holds a WebGL context').toBe(false);
  });
});
