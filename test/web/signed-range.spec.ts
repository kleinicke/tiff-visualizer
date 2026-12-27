import { test, expect, type Page } from '@playwright/test';
import { scalarTiff } from './scalar-tiff';
import { collectProblems } from './viewer-automation';

/** A manual range starts from what is on screen, and signed data can be centered on zero. */

const WIDTH = 201, HEIGHT = 100;
/** A horizontal ramp from -2 to 8; zero is at column 40. */
const ramp = {
  name: 'difference.tif', mimeType: 'image/tiff',
  buffer: Buffer.from(scalarTiff(Float32Array.from({ length: WIDTH * HEIGHT }, (_, i) => (i % WIDTH) / 20 - 2), WIDTH, 32, 3)),
};
const run = (page: Page, command: string) => page.evaluate(name => {
  (window as any).acquireVsCodeApi().postMessage({ type: 'executeCommand', command: name });
}, command);
const pixel = (page: Page, x: number) => page.locator('body > canvas:not(.measure-overlay)').evaluate((canvas: HTMLCanvasElement, x) => {
  const copy = document.createElement('canvas');
  copy.width = canvas.width; copy.height = canvas.height;
  const context = copy.getContext('2d')!;
  context.drawImage(canvas, 0, 0);
  return Array.from(context.getImageData(x, 50, 1, 1).data.subarray(0, 3));
}, x);

async function setAuto(page: Page) {
  await run(page, 'tiffVisualizer.setNormalizationRange');
  await page.getByRole('radio', { name: /Auto-normalize/ }).check();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.web-statusbar, #web-statusbar, body').first()).toContainText('[-2, 8]');
}

test('a manual range starts from the range on screen', async ({ page }) => {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(ramp);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/);
  await setAuto(page);
  await run(page, 'tiffVisualizer.setNormalizationRange');
  await expect(page.locator('input[name="minimum"]')).toHaveValue('-2');
  await expect(page.locator('input[name="maximum"]')).toHaveValue('8');
  // Choosing Manual without typing keeps the picture as it is.
  const before = await pixel(page, 120);
  await page.getByRole('radio', { name: 'Manual display range' }).check();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('body')).toContainText('Norm: [-2, 8]');
  expect(await pixel(page, 120)).toEqual(before);
});

test('a range centered on zero draws zero in the middle of blue-white-red', async ({ page }) => {
  const problems = collectProblems(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(ramp);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/);
  await run(page, 'tiffVisualizer.applyColormap');
  await expect(page.locator('#web-control-popover')).toBeVisible();
  await page.getByRole('combobox', { name: 'Colormap', exact: true }).selectOption('rdbu');
  await page.getByRole('button', { name: 'Apply' }).click();
  await run(page, 'tiffVisualizer.setNormalizationRange');
  // The image opened in gamma mode, so its own range is not measured yet.
  await page.getByRole('radio', { name: /centered on zero/ }).check();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('body')).toContainText('Norm: [-8, 8]');
  await expect.poll(async () => Math.min(...await pixel(page, 40)), 'zero is white').toBeGreaterThan(240);
  const [red, , blue] = await pixel(page, 200);
  expect(red - blue, 'the largest value is red').toBeGreaterThan(60);
  const low = await pixel(page, 0);
  expect(low[2] - low[0], '-2 is a light blue').toBeGreaterThan(10);
  expect(problems).toEqual([]);
});
