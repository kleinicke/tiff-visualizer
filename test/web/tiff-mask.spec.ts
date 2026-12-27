import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

const UPNG = createRequire(__filename)('upng-js');

/**
 * Mask pages (written by GDAL) name the pixels outside the scene. They are
 * hidden like nodata until **Show Masked Pixels** is chosen. The ranges below
 * are those of rasterio's masked arrays.
 */

// The page's service worker would fetch past the route below.
test.use({ serviceWorkers: 'block' });
const REMOTE = 'https://tiff.test/';

async function open(page: Page, name: string, source: string): Promise<void> {
  await captureViewerMessages(page);
  if (source === 'disk') { await openInViewer(page, `test-samples/${name}`); return; }
  await page.route(REMOTE + '**', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' };
    if (route.request().method() === 'OPTIONS') { return route.fulfill({ status: 204, headers }); }
    const file = fs.readFileSync(path.resolve('test-samples', name));
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? '')!;
    const end = Math.min(Number(to), file.length - 1);
    await route.fulfill({ status: 206, body: file.subarray(Number(from), end + 1), headers: { ...headers, 'content-range': `bytes ${from}-${end}/${file.length}` } });
  });
  await page.goto('/?source=' + encodeURIComponent(REMOTE + name), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}

const image = (page: Page) => page.locator('canvas.scale-to-fit, .pyramid-scene').first();
const status = (page: Page) => page.locator('#web-status-normalization');

async function menu(page: Page, entry: string): Promise<void> {
  await image(page).click({ button: 'right' });
  await page.getByText(entry, { exact: true }).click();
}

/** The readout at a pixel of an image `width` x `height` large. */
async function expectReadout(page: Page, [x, y]: readonly [number, number], [width, height]: readonly [number, number], text: string): Promise<void> {
  await expect(async () => {
    const box = (await image(page).boundingBox())!;
    await page.mouse.move(box.x + 2, box.y + 2);
    await page.mouse.move(box.x + box.width * (x + 0.5) / width, box.y + box.height * (y + 0.5) / height);
    await expect(page.locator('#web-status-size')).toContainText(text, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
}

/** Red, green and blue painted at a pixel. */
async function painted(page: Page, x: number, y: number): Promise<number[]> {
  const { png } = await automation(page, 'capture');
  const shot = UPNG.decode(Uint8Array.from(Buffer.from(png, 'base64')).buffer);
  return [...new Uint8Array(UPNG.toRGBA8(shot)[0]).subarray((y * shot.width + x) * 4, (y * shot.width + x) * 4 + 3)];
}

const OUTSIDE = [5, 100] as const, INSIDE = [100, 60] as const, SIZE = [256, 192] as const;

for (const source of ['disk', 'a URL']) {
  for (const [name, range, all, inside, outside] of [
    ['masked_uint16_overviews.tif', '[1160, 3804]', '[1160, 60000]', '2040', '60000'],
    ['masked_float32.tif', '[-3.1', '[-1', '-0.2000', '-1.000e+30'],
  ] as const) {
    test(`${name} from ${source} hides the pixels outside its mask until they are asked for`, async ({ page }) => {
      const problems = collectProblems(page);
      await open(page, name, source);
      await expect(status(page)).toContainText(range);
      await expectReadout(page, INSIDE, SIZE, inside);
      await expectReadout(page, OUTSIDE, SIZE, 'nodata');
      expect(await painted(page, ...OUTSIDE)).toEqual([0, 0, 0]);
      expect((await painted(page, ...INSIDE))[0]).toBeGreaterThan(40);

      const row = async () => (await automation(page, 'region', { x: 0, y: 0, width: 256, height: 192 })).rows.at(-1);
      const seen = await row();

      await menu(page, 'Show Masked Pixels');
      await expect(status(page)).toContainText(all);
      const whole = await row();
      // Measurements leave the hidden pixels out as well.
      expect(Math.max(Math.abs(seen.min), Math.abs(seen.max))).toBeLessThan(3805);
      expect(Math.max(Math.abs(whole.min), Math.abs(whole.max))).toBeGreaterThan(59000);
      await expectReadout(page, OUTSIDE, SIZE, outside);

      await menu(page, 'Hide Masked Pixels');
      await expect(status(page)).toContainText(range);
      await expectReadout(page, OUTSIDE, SIZE, 'nodata');
      expect(problems).toEqual([]);
    });
  }

  test(`a masked colour TIFF from ${source} keeps its colours inside the scene`, async ({ page }) => {
    await open(page, 'masked_rgb8.tif', source);
    await expect.poll(() => painted(page, ...INSIDE)).toEqual([110, 90, 90]);
    expect(await painted(page, ...OUTSIDE)).toEqual([0, 0, 0]);
    await expectReadout(page, OUTSIDE, SIZE, 'nodata');
    await expectReadout(page, INSIDE, SIZE, '110 090 090');
    await menu(page, 'Show Masked Pixels');
    await expect.poll(() => painted(page, ...OUTSIDE)).toEqual([255, 255, 255]);
    expect(await painted(page, ...INSIDE)).toEqual([110, 90, 90]);
  });

  test(`the tiles of a large masked TIFF from ${source} hide the same pixels`, async ({ page }) => {
    await open(page, 'masked_large_uint8.tif', source);
    const size = [8192, 8192] as const;
    await expectReadout(page, [500, 500], size, 'nodata');
    await expectReadout(page, [5000, 3000], size, '112');
    // At full size the picture is drawn from the tiles of the full page.
    await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, location.origin));
    await expect.poll(async () => (await image(page).boundingBox())!.width).toBe(8192);
    const at = async (x: number, y: number) => {
      const box = (await image(page).boundingBox())!;
      const [left, top] = [Math.max(0, box.x), Math.max(0, box.y)];
      await page.mouse.move(left + 300, top + 300);
      await page.evaluate(([dx, dy]) => (document.scrollingElement ?? document.body).scrollBy(dx, dy), [box.x + x - 400, box.y + y - 300]);
      const moved = (await image(page).boundingBox())!;
      return { x: moved.x + x, y: moved.y + y };
    };
    for (const [x, y, text] of [[500, 500, 'nodata'], [5000, 3000, '112']] as const) {
      const point = await at(x, y);
      await expect(async () => {
        await page.mouse.move(point.x + 5, point.y);
        await page.mouse.move(point.x, point.y);
        await expect(page.locator('#web-status-size')).toContainText(text, { timeout: 1000 });
      }).toPass({ timeout: 10_000 });
      const shot = UPNG.decode(new Uint8Array(await page.screenshot({ clip: { x: point.x, y: point.y, width: 1, height: 1 } })).buffer);
      const [level] = new Uint8Array(UPNG.toRGBA8(shot)[0]);
      // An 8-bit image is painted as it is stored, and hidden pixels are black.
      expect(level).toBe(text === 'nodata' ? 0 : 112);
    }
  });
}

test('a file without a mask has no entry for it', async ({ page }) => {
  await open(page, 'jpeg_ycbcr_tiled.tif', 'disk');
  await image(page).click({ button: 'right' });
  await expect(page.getByText('Show Measure Panel')).toBeVisible();
  await expect(page.getByText('Masked Pixels')).toHaveCount(0);
});
