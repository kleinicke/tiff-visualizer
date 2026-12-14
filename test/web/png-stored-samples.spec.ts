import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

// An 8-bit PNG with a gAMA (or cHRM/iCCP) chunk is colour-managed by the
// browser's decoder: with gAMA 1.0 the stored values 0, 1, 2, 3 read back as
// 0, 13, 22, 28. Pixel values, statistics and exports must be what the file
// stores, so such files are decoded from their samples.
test('an 8-bit PNG with gAMA reports its stored samples', async ({ page }) => {
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, 'test-samples/gray8_gama1.png');
  expect(inspect).toMatchObject({ width: 16, height: 16, channels: 1, typeMax: 255 });
  const region = await automation(page, 'region', { x: 0, y: 0, width: 4, height: 1 });
  expect(region.rows[0]).toMatchObject({ min: 0, max: 3, mean: 1.5 });
});
