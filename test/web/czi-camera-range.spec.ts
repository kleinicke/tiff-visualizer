import { expect, test, type Page } from '@playwright/test';

import { cziFile } from './czi-file';
import { captureViewerMessages, collectProblems } from './viewer-automation';

/** A 12-bit camera in 16-bit samples: a dark and a bright half. */
const camera = (bright: number) => cziFile(
  [{ x: 0, y: 0, width: 20, height: 20, fill: 0 }, { x: 20, y: 0, width: 20, height: 20, fill: bright }],
  { pixels: 'Gray16', metadata: '<ImageDocument><Metadata><Information><Image><ComponentBitCount>12</ComponentBitCount></Image></Information></Metadata></ImageDocument>' });

async function brightHalf(page: Page): Promise<number> {
  return page.locator('body > canvas:not(.measure-overlay)').first().evaluate(canvas => {
    const copy = document.createElement('canvas');
    copy.width = 40; copy.height = 20;
    const context = copy.getContext('2d')!;
    context.drawImage(canvas as HTMLCanvasElement, 0, 0);
    return context.getImageData(30, 10, 1, 1).data[0];
  });
}

async function openInGammaMode(page: Page, buffer: Buffer): Promise<void> {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({ name: 'camera.czi', mimeType: '', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await expect.poll(() => brightHalf(page), 'automatic range on opening').toBe(255);
  await page.evaluate(() => window.postMessage({ type: 'updateSettings', settings: {
    normalization: { min: 0, max: 1, autoNormalize: false, gammaMode: true }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 },
  } }, '*'));
}

test('gamma mode spans the range of a 12-bit camera', async ({ page }) => {
  const problems = collectProblems(page);
  await openInGammaMode(page, camera(2048));
  await expect.poll(() => brightHalf(page)).toBeGreaterThan(125);
  expect(await brightHalf(page)).toBeLessThan(131);
  expect(problems).toEqual([]);
});

test('a sample above the stated bit depth keeps the full range', async ({ page }) => {
  await openInGammaMode(page, camera(8192));
  await expect.poll(() => brightHalf(page)).toBeLessThan(35);
  expect(await brightHalf(page)).toBeGreaterThan(28);
});
