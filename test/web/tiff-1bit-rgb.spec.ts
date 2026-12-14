import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

// 1-bit RGB is valid TIFF but rare. The tiff crate refuses it, and the
// geotiff.js fallback misread contiguous samples, so pixel (0, 1) came back
// as (0, 0, 0) instead of (0, 1, 1). Every layout must report the stored
// 0/1 samples (red x & 1, green y & 1, blue (x + y) / 2 & 1).
const expected = (x: number, y: number) => [x & 1, y & 1, ((x + y) >> 1) & 1];

for (const layout of ['strips', 'tiles', 'planar']) {
  test(`1-bit RGB ${layout} reports its stored samples`, async ({ page }) => {
    await captureViewerMessages(page);
    const problems = collectProblems(page);
    const { inspect } = await openInViewer(page, `test-samples/e2e/rgb_1bit_${layout}.tif`);
    expect(inspect).toMatchObject({ width: 37, height: 19, channels: 3, typeMax: 1 });
    for (const [x, y] of [[0, 0], [0, 1], [1, 0], [29, 7], [36, 18], [17, 16], [15, 3]]) {
      const { values } = await automation(page, 'pixel', { x, y });
      expect(values.slice(0, 3), `pixel ${x},${y}`).toEqual(expected(x, y));
    }
    expect(problems).toEqual([]);
  });
}
