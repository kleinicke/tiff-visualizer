import { test, expect, type Page } from '@playwright/test';
import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

const POINTS = [[3, 2], [35, 17], [66, 38]];

const samples = (page: Page) => Promise.all(POINTS.map(async ([x, y]) =>
  (await automation(page, 'pixel', { x, y })).values as number[]));

/** Compression 6 in the three forms that writers gave it. */
for (const [file, jpeg] of [
  ['ojpeg_jif.tif', 'ojpeg.jpg'],
  ['ojpeg_header.tif', 'ojpeg.jpg'],
  ['ojpeg_tables.tif', 'ojpeg_tables.jpg'],
  ['ojpeg_tables_gray.tif', 'ojpeg_tables_gray.jpg'],
]) {
  test(`${file} shows the picture of its JPEG`, async ({ page }) => {
    await captureViewerMessages(page);
    await openInViewer(page, `test-samples/${jpeg}`);
    const expected = await samples(page);
    await openInViewer(page, `test-samples/${file}`);
    const shown = await samples(page);
    shown.forEach((values, point) => values.forEach((value, channel) => {
      // The two decoders may round the chroma differently.
      expect(Math.abs(value - expected[point][channel]), `${POINTS[point]} ${channel}`).toBeLessThanOrEqual(3);
    }));
  });
}
