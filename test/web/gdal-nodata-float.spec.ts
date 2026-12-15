import { expect, test } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * GDAL_NODATA is text. On a Float32 raster, "-3.4e+38" parses to a double
 * that no 32-bit sample equals, so the sentinel row used to count as data
 * and dragged the mean to -1.7e37. GDAL compares the sentinel cast to the
 * band type; so does the viewer.
 */
test('a float32 GDAL_NODATA written as rounded text still excludes its pixels', async ({ page }) => {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, 'test-samples/gdal_nodata_f32_text.tif');
  const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
  const row = region.rows[0];
  // Rows 1-2 hold 4.5 .. 11.5.
  expect(row.mean).toBeCloseTo(8, 6);
  expect([row.min, row.max]).toEqual([4.5, 11.5]);
  expect(problems).toEqual([]);
});
