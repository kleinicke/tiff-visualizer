import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A 2x2 float32 FITS cube with `planes` planes; plane p holds 10p + 1. */
function fitsCube(planes: number): Buffer {
  const cards = [
    'SIMPLE  =                    T',
    'BITPIX  =                  -32',
    'NAXIS   =                    3',
    'NAXIS1  =                    2',
    'NAXIS2  =                    2',
    `NAXIS3  = ${String(planes).padStart(20)}`,
    "CTYPE3  = 'VELO-LSR'",
    'END',
  ].map(card => card.padEnd(80)).join('');
  const header = Buffer.from(cards.padEnd(Math.ceil(cards.length / 2880) * 2880), 'latin1');
  const data = Buffer.alloc(Math.ceil((planes * 4 * 4) / 2880) * 2880);
  for (let p = 0; p < planes; p++) {
    for (let i = 0; i < 4; i++) {
      data.writeFloatBE(10 * p + 1, (p * 4 + i) * 4);
    }
  }
  return Buffer.concat([header, data]);
}

async function pixel(page: Page) {
  return page.evaluate(() => new Promise<number[]>((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => reject(new Error('Pixel request timed out')), 5000);
    const listener = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.type !== 'automationResult' || message.id !== id) return;
      window.removeEventListener('__fitsMessage', listener); clearTimeout(timer);
      if (message.error) reject(new Error(message.error));
      else resolve(message.result.values);
    };
    window.addEventListener('__fitsMessage', listener);
    window.postMessage({ type: 'automationRequest', id, operation: 'pixel', args: { x: 0, y: 0 } }, location.origin);
  }));
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, set(factory) {
      Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, value: () => {
        const api = factory(); const post = api.postMessage;
        api.postMessage = (message: unknown) => {
          window.dispatchEvent(new CustomEvent('__fitsMessage', { detail: message }));
          return post(message);
        };
        return api;
      } });
    } });
  });
});

// A FITS data cube showed only its first plane ("firstPlaneOnly"); its extra
// axes now use the plane navigation the other dataset formats share.
test('a FITS cube steps through its planes with the shared plane control', async ({ page }) => {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'cube.fits', mimeType: 'application/octet-stream', buffer: fitsCube(3) });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => pixel(page)).toEqual([1]);
  const overlay = page.locator('.dataset-overlay');
  const slider = overlay.locator('input[type=range]');
  await expect(slider).toHaveCount(1);
  await slider.fill('2'); await slider.dispatchEvent('input');
  await expect.poll(() => pixel(page)).toEqual([21]);
  await expect(overlay).not.toHaveClass(/dataset-overlay--loading/);
  await slider.fill('1'); await slider.dispatchEvent('input');
  await expect.poll(() => pixel(page)).toEqual([11]);
});

test('a plain FITS image shows no plane control', async ({ page }) => {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'plane.fits', mimeType: 'application/octet-stream', buffer: fitsCube(1) });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => pixel(page)).toEqual([1]);
  await expect(page.locator('.dataset-overlay input[type=range]')).toHaveCount(0);
});

// Tile-compressed cubes used to stop at their first plane. These Rice tiles
// are two planes deep, so plane 1 is the second slice of the first tile layer.
test('a tile-compressed FITS cube steps through its planes', async ({ page }) => {
  const cube = readFileSync(join(__dirname, '../../test-samples/scientific/synthetic-cube-rice.fits.fz'));
  const plain = readFileSync(join(__dirname, '../../test-samples/scientific/synthetic-cube.fits'));
  // The top-left pixel of plane p: FITS rows run bottom-up, so the last
  // stored row of that plane in the uncompressed cube (int16, big-endian).
  const expected = (p: number) => plain.readInt16BE(2880 + (p * 24 * 20 + 19 * 24) * 2);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'cube.fits.fz', mimeType: 'application/octet-stream', buffer: cube });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => pixel(page)).toEqual([expected(0)]);
  const slider = page.locator('.dataset-overlay input[type=range]');
  await expect(slider).toHaveCount(1);
  for (const p of [1, 4, 3]) {
    await slider.fill(String(p)); await slider.dispatchEvent('input');
    await expect.poll(() => pixel(page)).toEqual([expected(p)]);
  }
});
