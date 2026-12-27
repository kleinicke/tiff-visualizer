import path from 'node:path';

import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * `[x, y, r, g, b]` as libavif 1.x decodes each file (through imagecodecs).
 * It interpolates halved chroma a little differently from this viewer, which
 * shows only between samples of a steep gradient.
 */
const CASES = [
  { file: 'avif_10bit_420.avif', bits: 10, tolerance: 2, pixels: [[0, 0, 0, 102, 203], [63, 47, 920, 921, 923], [31, 20, 454, 452, 537], [10, 40, 147, 798, 531], [50, 5, 730, 189, 561], [17, 33, 251, 677, 531]] },
  { file: 'avif_12bit_422.avif', bits: 12, tolerance: 2, pixels: [[0, 0, 27, 401, 831], [63, 47, 3669, 3692, 3682], [31, 20, 1811, 1807, 2146], [10, 40, 582, 3195, 2120], [50, 5, 2926, 757, 2250], [17, 33, 991, 2710, 2115]] },
  { file: 'avif_12bit_444.avif', bits: 12, tolerance: 1, pixels: [[0, 0, 10, 410, 825], [63, 47, 3680, 3687, 3679], [31, 20, 1808, 1808, 2148], [10, 40, 583, 3194, 2123], [50, 5, 2925, 758, 2251], [17, 33, 995, 2707, 2119]] },
];

for (const { file, bits, tolerance, pixels } of CASES) test(`${file} keeps its ${bits} bits`, async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  const { inspect } = await openInViewer(page, path.resolve('test-samples', file));
  expect([inspect.width, inspect.height, inspect.channels, inspect.sourceNumericType, inspect.typeMax]).toEqual([64, 48, 3, 'uint16', 2 ** bits - 1]);
  const shown = await page.evaluate(() => {
    const element = document.querySelector<HTMLCanvasElement | HTMLImageElement>('canvas.scale-to-fit, img.scale-to-fit')!;
    const copy = document.createElement('canvas');
    [copy.width, copy.height] = [64, 48];
    const context = copy.getContext('2d')!;
    context.drawImage(element, 0, 0);
    return Array.from(context.getImageData(0, 0, 64, 48).data);
  });
  for (const [x, y, ...rgb] of pixels) {
    const { values } = await automation(page, 'pixel', { x, y });
    for (let c = 0; c < 3; c++) {
      expect(Math.abs(values[c] - rgb[c]), `${x}, ${y}, channel ${c}: ${values} for ${rgb}`).toBeLessThanOrEqual(tolerance);
      expect(Math.abs(shown[(y * 64 + x) * 4 + c] - values[c] * 255 / inspect.typeMax)).toBeLessThanOrEqual(2);
    }
  }
  expect(problems).toEqual([]);
});
