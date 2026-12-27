import { test, expect, type Page } from '@playwright/test';
import { scalarTiff } from './scalar-tiff';
import { collectProblems } from './viewer-automation';

/** Masks in label colours, and a display range that a few hot pixels cannot spoil. */

const SIZE = 80;
const run = (page: Page, command: string) => page.evaluate(name => {
  (window as any).acquireVsCodeApi().postMessage({ type: 'executeCommand', command: name });
}, command);
async function open(page: Page, name: string, samples: Uint16Array, bits: 16) {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'image/tiff', buffer: Buffer.from(scalarTiff(samples, SIZE, bits, 1)) });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/);
}
const colors = (page: Page, columns: number[]) => page.locator('body > canvas:not(.measure-overlay)').evaluate((canvas: HTMLCanvasElement, columns) => {
  const copy = document.createElement('canvas');
  copy.width = canvas.width; copy.height = canvas.height;
  const context = copy.getContext('2d')!;
  context.drawImage(canvas, 0, 0);
  return columns.map(x => Array.from(context.getImageData(x, 40, 1, 1).data.subarray(0, 3)).join());
}, columns);

/** Ten columns per label. */
const LABELS = [0, 1, 2, 3, 255, 256, 257, 40000];
const mask = Uint16Array.from({ length: SIZE * SIZE }, (_, i) => LABELS[Math.floor((i % SIZE) / 10)]);
const CENTERS = LABELS.map((_, i) => i * 10 + 5);

test('every label has its own colour, whatever the display range', async ({ page }) => {
  const problems = collectProblems(page);
  await open(page, 'cells.tif', mask, 16);
  await run(page, 'tiffVisualizer.applyColormap');
  await expect(page.locator('#web-control-popover')).toBeVisible();
  await page.getByRole('combobox', { name: 'Colormap', exact: true }).selectOption('labels');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect.poll(async () => new Set(await colors(page, CENTERS)).size).toBe(6);
  const drawn = await colors(page, CENTERS);
  expect(drawn[0], 'the background is black').toBe('0,0,0');
  expect(drawn[5], 'the 255 colours repeat').toBe(drawn[1]);
  expect(drawn[6]).toBe(drawn[2]);

  await run(page, 'tiffVisualizer.setNormalizationRange');
  await page.locator('input[name="minimum"]').fill('100');
  await page.locator('input[name="maximum"]').fill('200');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('body')).toContainText('Norm: [100, 200]');
  expect(await colors(page, CENTERS)).toEqual(drawn);

  // Transparent no-value pixels are drawn on the CPU: the same colours there.
  await page.evaluate(() => {
    const canvas = document.querySelector('body > canvas:not(.measure-overlay)');
    (window as any).__before = canvas;
  });
  await run(page, 'tiffVisualizer.toggleNanColor');
  await run(page, 'tiffVisualizer.toggleNanColor');
  await page.waitForTimeout(500);
  expect(await colors(page, CENTERS)).toEqual(drawn);
  expect(problems).toEqual([]);
});

test('a range without outliers ignores a hot pixel', async ({ page }) => {
  const samples = Uint16Array.from({ length: SIZE * SIZE }, (_, i) => 1000 + (i % SIZE));
  samples[7] = 65535;
  samples[1234] = 0;
  await open(page, 'hot-pixel.tif', samples, 16);
  await run(page, 'tiffVisualizer.setNormalizationRange');
  await page.getByRole('radio', { name: /without outliers/ }).check();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('body')).toContainText('Norm: [1000, 1079]');
  await expect.poll(() => colors(page, [0, 79])).toEqual(['0,0,0', '255,255,255']);
});
