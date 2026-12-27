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

test('a large JPEG 2000 opens reduced and measures the stored samples', async ({ page }) => {
  await captureViewerMessages(page);
  const file = 'test-samples/standalone_rgb8.jp2';
  const measured = async (region: Record<string, number>) => {
    const { rows } = await automation(page, 'region', region);
    return rows.map(({ mean, min, max }: Record<string, number>) => ({ mean, min, max }));
  };
  await openInViewer(page, file);
  const whole = await measured({ x: 8, y: 6, width: 40, height: 34 });
  expect(whole.length).toBeGreaterThan(0);

  // A committed sample stands in for a file of 50 megapixels.
  await page.addInitScript(() => { (globalThis as any).__tiffVisualizerJp2SceneMinPixels = 1000; });
  const { inspect } = await openInViewer(page, file);
  const scene = page.locator('.pyramid-scene');
  await expect(scene).toHaveAttribute('data-scene-width', '64');
  await expect(scene).toHaveAttribute('data-scene-height', '48');
  expect([inspect.width, inspect.height, inspect.fullWidth, inspect.fullHeight]).toEqual([32, 24, 64, 48]);
  expect(await measured({ x: 4, y: 3, width: 20, height: 17 })).toEqual(whole);
});
