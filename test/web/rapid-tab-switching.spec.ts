import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

// Tabs over every decoder family: switching while earlier opens are still
// decoding must end on the last chosen tab with that file's own settings.
const names = ['house.tif', 'png_u16_gray.png', 'hdr_pool_rgb.hdr', 'exr_zip_rgbaz_f32.exr', 'standalone_gray16.jxl',
  'npy_f32_gray.npy', 'pfm_color.pfm', 'tga_rgb24_rle.tga', 'webp_exif_rotate90.webp', 'jp2_u16.tif', 'standalone_rgb8.jp2', 'test.ppm'];

/** Settings without the per-open blob URL; an absent colormap means none. */
function norm(s: Record<string, any>) { const { src, displayColormap, ...rest } = s; return { ...rest, cm: displayColormap ?? 'none' }; }
/** What the viewer shows when the file is opened on its own. */
async function alone(page: Page, name: string) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples', name));
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const i = await automation(page, 'inspect');
  const p = await automation(page, 'pixel', { x: 1, y: 1 });
  return JSON.stringify({ w: i.width, h: i.height, p: p, s: norm(i.settings) });
}

for (const order of [[11, 3, 7, 1, 9, 4], [0, 5, 2, 10, 6, 8], [4, 4, 1, 0, 2, 3]]) {
  test(`rapid switching ends on the right image ${order.join(',')}`, async ({ page }) => {
    await captureViewerMessages(page);
    const problems = collectProblems(page);
    const expected = await alone(page, names[order[order.length - 1]]);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('#web-file-input').setInputFiles(names.map(n => path.resolve('test-samples', n)));
    const tabs = page.locator('.web-image-tab-select');
    await expect(tabs).toHaveCount(names.length);
    for (const index of order) { await tabs.nth(index).click(); await page.waitForTimeout(15); }
    await expect(tabs.nth(order[order.length - 1])).toHaveAttribute('aria-selected', 'true');
    await page.waitForTimeout(3000);
    const i = await automation(page, 'inspect');
    const p = await automation(page, 'pixel', { x: 1, y: 1 });
    expect(JSON.stringify({ w: i.width, h: i.height, p, s: norm(i.settings) })).toBe(expected);
    expect(problems).toEqual([]);
  });
}

test('closing the loading tab shows the neighbour', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  const expected = await alone(page, names[2]);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(names.slice(0, 4).map(n => path.resolve('test-samples', n)));
  const tabs = page.locator('.web-image-tab-select');
  await expect(tabs).toHaveCount(4);
  await tabs.nth(1).click();
  await page.locator('.web-image-tab-close').nth(1).click({ force: true });
  await expect(tabs).toHaveCount(3);
  await page.waitForTimeout(3000);
  const i = await automation(page, 'inspect');
  const p = await automation(page, 'pixel', { x: 1, y: 1 });
  expect(JSON.stringify({ w: i.width, h: i.height, p, s: norm(i.settings) })).toBe(expected);
  expect(problems).toEqual([]);
});
