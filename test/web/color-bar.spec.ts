import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { scalarTiff } from './scalar-tiff';
import { collectProblems } from './viewer-automation';

/** The intensity color bar: on screen, in exports, and in the clipboard. */

const WIDTH = 200, HEIGHT = 150;
/** A horizontal ramp from 0 to 10. */
const ramp = {
  name: 'ramp.tif', mimeType: 'image/tiff',
  buffer: Buffer.from(scalarTiff(Float32Array.from({ length: WIDTH * HEIGHT }, (_, i) => (i % WIDTH) / (WIDTH - 1) * 10), WIDTH, 32, 3)),
};
const bar = (page: Page) => page.locator('.color-bar-overlay');
const image = (page: Page) => page.locator('body > canvas:not(.measure-overlay)');
const run = (page: Page, command: string) => page.evaluate(name => {
  (window as any).acquireVsCodeApi().postMessage({ type: 'executeCommand', command: name });
}, command);

async function open(page: Page, file: string | typeof ramp) {
  await page.locator('#web-file-input').setInputFiles(typeof file === 'string' ? path.resolve(file) : file);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}

/** The bar's colour near its top and bottom end. */
const ends = (page: Page) => bar(page).locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
  const context = canvas.getContext('2d')!;
  return [14, canvas.height - 15].map(y => Array.from(context.getImageData(14, y, 1, 1).data.subarray(0, 3)));
});

const decodePng = (page: Page, bytes: Buffer) => page.evaluate(async base64 => {
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  return { width: bitmap.width, height: bitmap.height, data: Array.from(context.getImageData(0, 0, bitmap.width, bitmap.height).data) };
}, bytes.toString('base64'));

async function exported(page: Page) {
  const download = page.waitForEvent('download');
  await run(page, 'tiffVisualizer.exportLayers');
  // The format popover starts on the PNG that matches the view: with the bar while it is shown.
  await page.locator('#web-control-popover').getByRole('button', { name: 'Export' }).click();
  return decodePng(page, fs.readFileSync(await (await download).path()));
}

test('the color bar toggles from the menu and follows the colormap', async ({ page }) => {
  const problems = collectProblems(page);
  await page.goto('/');
  await open(page, ramp);
  await expect(bar(page)).toBeHidden();
  await image(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show Color Bar', exact: true }).click();
  await expect(bar(page)).toBeVisible();
  const [top, bottom] = await ends(page);
  expect(top[0]).toBeGreaterThan(240);
  expect(bottom[0]).toBeLessThan(15);

  await run(page, 'tiffVisualizer.applyColormap');
  await expect(page.locator('#web-control-popover')).toBeVisible();
  await page.getByRole('combobox', { name: 'Colormap', exact: true }).selectOption('viridis');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect.poll(async () => (await ends(page))[0][2], 'viridis ends in yellow').toBeLessThan(60);
  expect((await ends(page))[1][2], 'and starts in purple').toBeGreaterThan(70);

  await image(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide Color Bar', exact: true }).click();
  await expect(bar(page)).toBeHidden();
  expect(problems).toEqual([]);
});

test('the color bar can be dragged and returns on double-click without zooming', async ({ page }) => {
  await page.goto('/');
  await open(page, ramp);
  await run(page, 'tiffVisualizer.toggleColorBar');
  await expect(bar(page)).toBeVisible();
  const zoom = await page.locator('#web-status-zoom').textContent();
  const start = (await bar(page).boundingBox())!;
  await page.mouse.move(start.x + 10, start.y + 20);
  await page.mouse.down();
  await page.mouse.move(110, start.y + 60, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await bar(page).boundingBox())!.x)).toBe(100);
  await bar(page).dblclick();
  await expect.poll(async () => (await bar(page).boundingBox())!.x).toBe(start.x);
  expect(await page.locator('#web-status-zoom').textContent()).toBe(zoom);
});

test('a fitted wide image leaves room for the bar, and takes the whole window without it', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto('/');
  const wide = { ...ramp, buffer: Buffer.from(scalarTiff(Float32Array.from({ length: 600 * 100 }, (_, i) => i % 600), 600, 32, 3)) };
  await open(page, wide);
  const box = async (of: typeof image) => (await of(page).boundingBox())!;
  const full = await box(image);
  await run(page, 'tiffVisualizer.toggleColorBar');
  await expect(bar(page)).toBeVisible();
  const beside = await box(image);
  expect(beside.x).toBeGreaterThanOrEqual(9);
  expect(beside.x + beside.width).toBeLessThanOrEqual((await box(bar)).x);
  expect(beside.width / beside.height).toBeCloseTo(6, 1);

  // Moved by hand, the bar no longer takes room; put back, it does again.
  const start = await box(bar);
  await page.mouse.move(start.x + 10, start.y + 20);
  await page.mouse.down();
  await page.mouse.move(110, start.y + 20, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => box(image)).toEqual(full);
  await bar(page).dblclick();
  await expect.poll(() => box(image)).toEqual(beside);

  await run(page, 'tiffVisualizer.toggleColorBar');
  await expect.poll(() => box(image)).toEqual(full);
});

test('an image with enough space beside it stays where it is when the bar appears', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 700 });
  await page.goto('/');
  await open(page, ramp);
  const before = await image(page).boundingBox();
  await run(page, 'tiffVisualizer.toggleColorBar');
  await expect(bar(page)).toBeVisible();
  expect(await image(page).boundingBox()).toEqual(before);
});

test('a color image shows no bar, and the next single-channel image does', async ({ page }) => {
  await page.goto('/');
  await open(page, 'test-samples/png_u8_rgb.png');
  await run(page, 'tiffVisualizer.toggleColorBar');
  await expect(page.locator('#web-toast-region')).toContainText('single-channel');
  await expect(bar(page)).toBeHidden();
  await open(page, ramp);
  await expect(bar(page)).toBeVisible();
  await open(page, 'test-samples/png_u16_gray.png');
  await expect(bar(page)).toBeVisible();
  await page.evaluate(() => window.postMessage({ type: 'clearImage' }, location.origin));
  await expect(bar(page)).toBeHidden();
});

test('exports include the bar beside unchanged pixels only while it is shown', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await open(page, ramp);
  const plain = await exported(page);
  expect([plain.width, plain.height]).toEqual([WIDTH, HEIGHT]);

  await run(page, 'tiffVisualizer.toggleColorBar');
  await expect(bar(page)).toBeVisible();
  const withBar = await exported(page);
  expect(withBar.height).toBe(HEIGHT);
  expect(withBar.width).toBeGreaterThan(WIDTH + 30);
  for (let y = 0; y < HEIGHT; y++) {
    const row = withBar.data.slice(y * withBar.width * 4, (y * withBar.width + WIDTH) * 4);
    expect(row).toEqual(plain.data.slice(y * WIDTH * 4, (y + 1) * WIDTH * 4));
  }
  expect(withBar.data.slice(WIDTH * 4, WIDTH * 4 + 4), 'white page').toEqual([255, 255, 255, 255]);

  await image(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy Image with Color Bar', exact: true }).click();
  await expect(page.locator('.copy-notification')).toContainText('color bar copied');
  const copied = await page.evaluate(async () => {
    const bitmap = await createImageBitmap(await (await navigator.clipboard.read())[0].getType('image/png'));
    return [bitmap.width, bitmap.height];
  });
  expect(copied).toEqual([withBar.width, withBar.height]);
});
