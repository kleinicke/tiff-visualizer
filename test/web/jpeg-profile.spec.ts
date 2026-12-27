import { expect, test, type Page } from '@playwright/test';

import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

/**
 * A browser converts a tagged JPEG to sRGB, so its pixels are not the file's.
 * The viewer reads the stored samples itself, and draws them through the
 * profile once a display setting needs its own rendering.
 */

/** The colours on screen at some points, from whichever element shows the image. */
function shown(page: Page, points: number[][]) {
  return page.evaluate(points => {
    const element = document.querySelector<HTMLImageElement | HTMLCanvasElement>('body > img.scale-to-fit, body > canvas:not(.measure-overlay)')!;
    const copy = document.createElement('canvas');
    copy.width = element instanceof HTMLImageElement ? element.naturalWidth : element.width;
    copy.height = element instanceof HTMLImageElement ? element.naturalHeight : element.height;
    const context = copy.getContext('2d')!;
    context.drawImage(element, 0, 0);
    return { kind: element.tagName, pixels: points.map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data.subarray(0, 3))) };
  }, points);
}

const range = (gpuAcceleration: boolean, max = 255) => ({ settings: {
  gpuAcceleration, displayColormap: 'none', normalization: { autoNormalize: false, gammaMode: false, min: 0, max },
  gamma: { in: 1, out: 1 }, brightness: { offset: 0 },
} });

// Flat 100-pixel patches; the stored values are Pillow's, unconverted.
const files = [
  { file: 'display-p3-turned.jpg', points: [[249, 50], [249, 150], [149, 50], [49, 350]], stored: [[200, 40, 40], [40, 200, 40], [230, 181, 151], [245, 245, 245]] },
  { file: 'adobe-rgb.jpg', points: [[50, 50], [150, 50], [50, 150], [350, 250]], stored: [[200, 40, 40], [40, 200, 40], [230, 181, 151], [245, 245, 245]] },
  { file: 'grey-gamma18.jpg', points: [[50, 50], [150, 50], [50, 150], [350, 250]], stored: [[40], [200], [180], [245]] },
];

for (const { file, points, stored } of files) {
  for (const gpu of [true, false]) {
    test(`${file} reports stored values and keeps its colours (${gpu ? 'WebGL' : 'CPU'})`, async ({ page }) => {
      await captureViewerMessages(page);
      await openInViewer(page, `test-samples/jpegfamily/${file}`);
      for (const [i, [x, y]] of points.entries()) {
        await expect.poll(async () => (await automation(page, 'pixel', { x, y })).values).toEqual(stored[i]);
      }
      const native = await shown(page, points);
      expect(native.kind).toBe('IMG');
      // The conversion is visible, or this test would prove nothing.
      const difference = (a: number[][], b: number[][]) => Math.max(...a.flatMap((p, i) => p.map((v, c) => Math.abs(v - (b[i][c] ?? b[i][0])))));
      expect(difference(native.pixels, stored)).toBeGreaterThan(9);

      await automation(page, 'display', range(gpu));
      await expect.poll(async () => (await shown(page, points)).kind).toBe('CANVAS');
      expect(difference((await shown(page, points)).pixels, native.pixels)).toBeLessThanOrEqual(2);
      const [x, y] = points[0];
      expect((await automation(page, 'pixel', { x, y })).values).toEqual(stored[0]);
    });
  }
}

test('the Metadata panel names the profile, coding, quality and comment', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/jpegfamily/display-p3-turned.jpg');
  await page.evaluate(() => window.postMessage({ type: 'toggleMetadata' }, location.origin));
  const panel = page.locator('.metadata-panel, #metadata-panel').first();
  for (const text of ['Baseline', '4:2:0', 'about 90 of 100', 'Bench 4', 'P3', 'Orientation']) {
    await expect(panel).toContainText(text);
  }
});
