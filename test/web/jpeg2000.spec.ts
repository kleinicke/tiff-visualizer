import { test, expect } from '@playwright/test';

import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

const FILES = 'test-samples/jpeg2000/';

test('a fourth JPEG 2000 component is a band unless the file calls it opacity', async ({ page }) => {
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, FILES + 'comps4_noalpha.jp2');
  expect(inspect.channels).toBe(4);
  expect(await alphas(page)).toEqual([255]);
});

test('a one-bit JPEG 2000 opacity shows its colours fully opaque or not at all', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, FILES + 'mixed_prec_rgb_a1.jp2');
  expect(await alphas(page)).toEqual([0, 255]);
});

test('a JPEG 2000 with many components steps through them', async ({ page }) => {
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, FILES + 'comps5.jp2');
  expect(inspect.channels).toBe(3);
  const rgb = (await automation(page, 'pixel', { x: 20, y: 30 })).values;
  const select = page.locator('.dataset-overlay').locator('label', { hasText: /^Component\b/ }).locator('select');
  await expect(select).toHaveCount(1);
  for (const component of [2, 3]) {
    await select.selectOption({ label: String(component) });
    await expect.poll(async () => (await automation(page, 'pixel', { x: 20, y: 30 })).values).toEqual([rgb[component - 1]]);
  }
});

test('a JPEG 2000 that is cut short opens with a notice', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, FILES + 'trunc_tiles_60.j2k');
  await expect(page.getByText(/The file is cut short or damaged: \d+ of \d+ tiles are incomplete/).first()).toBeVisible();
});

/** The distinct opacities of the drawn picture. */
async function alphas(page: import('@playwright/test').Page): Promise<number[]> {
  const { png } = await automation(page, 'capture');
  return page.evaluate(async source => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + source;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    return [...new Set(data.filter((_, i) => i % 4 === 3))].sort((a, b) => a - b);
  }, png);
}
