import { expect, test } from '@playwright/test';
import path from 'node:path';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/**
 * Opening another file while one is still loading must show the newer file,
 * never let the superseded load finish on top of it, and treat the
 * cancellation as routine rather than reporting an error.
 */
const SLOW = [
  'test-samples/exr_zip_rgbaz_f32.exr',
  'test-samples/house.tif',
  'test-samples/shapes_hyper.tif',
  'test-samples/hdr_pool_rgb.hdr',
  'test-samples/scientific/synthetic-stack.czi',
  'test-samples/standalone_f32.jxl',
];
const SMALL = 'test-samples/png_rgba8_partial_alpha.png';

async function settled(page: import('@playwright/test').Page) {
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  // Give a superseded decode time to finish and (wrongly) install itself.
  await page.waitForTimeout(1500);
  return automation(page, 'inspect');
}

for (const slow of SLOW) {
  for (const delayMs of [0, 30, 120]) {
    test(`${path.basename(slow)} superseded after ${delayMs} ms`, async ({ page }) => {
      await captureViewerMessages(page);
      const problems = collectProblems(page);
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      const reference = await (async () => {
        await page.locator('#web-file-input').setInputFiles(path.resolve(SMALL));
        return settled(page);
      })();
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await page.locator('#web-file-input').setInputFiles(path.resolve(slow));
      await page.waitForTimeout(delayMs);
      await page.locator('#web-file-input').setInputFiles(path.resolve(SMALL));
      const shown = await settled(page);
      await expect(page.locator('body')).not.toHaveClass(/(^|\s)error(\s|$)/);
      expect([shown.width, shown.height, shown.channels, shown.typeMax])
        .toEqual([reference.width, reference.height, reference.channels, reference.typeMax]);
      expect(problems).toEqual([]);
    });
  }
}

test('the last of several quick opens wins', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const last = 'test-samples/house.tif';
  for (const file of [...SLOW.filter(file => file !== last), SMALL, last]) {
    await page.locator('#web-file-input').setInputFiles(path.resolve(file));
    await page.waitForTimeout(15);
  }
  const shown = await settled(page);
  const reference = await (async () => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('#web-file-input').setInputFiles(path.resolve(last));
    return settled(page);
  })();
  expect([shown.width, shown.height, shown.channels, shown.typeMax])
    .toEqual([reference.width, reference.height, reference.channels, reference.typeMax]);
  expect(problems).toEqual([]);
});
