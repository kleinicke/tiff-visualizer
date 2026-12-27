import { expect, test, type Page } from '@playwright/test';

import { cziFile } from './czi-file';
import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/** What the canvas shows at a pixel of an image drawn at its own size. */
async function painted(page: Page, x: number, y: number): Promise<number[]> {
  return page.locator('body > canvas:not(.measure-overlay)').first().evaluate((element, [x, y]) => {
    const canvas = element as HTMLCanvasElement;
    const copy = document.createElement('canvas');
    copy.width = canvas.width; copy.height = canvas.height;
    const context = copy.getContext('2d')!;
    context.drawImage(canvas, 0, 0);
    return [...context.getImageData(x, y, 1, 1).data];
  }, [x, y]);
}

test('an 8-bit colour CZI opens with its stored colours', async ({ page }) => {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({ name: 'slide.czi', mimeType: '', buffer: cziFile(
    [{ x: 0, y: 0, width: 20, height: 20, fill: 60 }, { x: 20, y: 0, width: 20, height: 20, fill: 120 }], { pixels: 'Bgr24' }) });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await expect.poll(() => painted(page, 5, 5)).toEqual([60, 60, 60, 255]);
  expect(await painted(page, 30, 5)).toEqual([120, 120, 120, 255]);
  expect(problems).toEqual([]);
});

test('an 8-bit JPEG XR photo opens with its stored colours', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/jpegxr/bgr24.jxr');
  for (const [x, y] of [[0, 0], [5, 7], [12, 19]]) {
    const { values } = await automation(page, 'pixel', { x, y });
    await expect.poll(() => painted(page, x, y)).toEqual([...values, 255]);
  }
});

test('an HDR screenshot opens with a white desktop', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/standalone_hdr_screenshot.jxr');
  await expect.poll(() => painted(page, 2, 2)).toEqual([255, 255, 255, 255]);
  // A fifth of white, encoded for the screen: 0.2 ^ (1 / 2.2).
  const [red, , , alpha] = await painted(page, 20, 20);
  expect(red).toBeGreaterThan(120);
  expect(red).toBeLessThan(126);
  expect(alpha).toBe(255);
  expect((await automation(page, 'pixel', { x: 81, y: 51 })).values).toEqual([12.5, 12.5, 12.5, 1]);
});
