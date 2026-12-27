import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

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

/** Count the reads of picked files and the bytes each decode request sends. */
async function countReads(page: Page) {
  await page.addInitScript(() => {
    (window as any).__reads = 0; (window as any).__sent = [];
    const readAsArrayBuffer = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function (blob: Blob) { (window as any).__reads++; return readAsArrayBuffer.call(this, blob); };
    const arrayBuffer = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () { if (this instanceof File) (window as any).__reads++; return arrayBuffer.call(this); };
    const fetch = window.fetch;
    window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
      if (String(input instanceof Request ? input.url : input).startsWith('blob:')) (window as any).__reads++;
      return fetch.call(this, input, init);
    };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (message?.format === 'fits') (window as any).__sent.push(message.buffer.byteLength);
      return (post as any).call(this, message, ...rest);
    } as any;
  });
}

// Every step used to read the complete cube again. The small cube is the
// hard case: its plane nearly fills the file, so the raster could be written
// over the source the worker keeps.
test('stepping through a FITS cube reads the file once', async ({ page }) => {
  await countReads(page);
  await page.goto('/');
  const file = fitsCube(3);
  await page.locator('#web-file-input').setInputFiles({ name: 'cube.fits', mimeType: 'application/octet-stream', buffer: file });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => pixel(page)).toEqual([1]);
  const reads = await page.evaluate(() => (window as any).__reads);
  const slider = page.locator('.dataset-overlay input[type=range]');
  for (const plane of [2, 1, 0, 2]) {
    await slider.fill(String(plane)); await slider.dispatchEvent('input');
    await expect.poll(() => pixel(page)).toEqual([10 * plane + 1]);
  }
  expect(await page.evaluate(() => (window as any).__reads)).toBe(reads);
  const sent: number[] = await page.evaluate(() => (window as any).__sent);
  expect(sent[0]).toBe(file.length);
  expect(sent.length).toBeGreaterThanOrEqual(5);
  expect(sent.slice(1).every(bytes => bytes === 0)).toBe(true);
});

// The worker keeps one file. When another took its place, returning to the
// cube sends it again rather than decoding it on the page's thread.
test('a FITS cube the worker let go is read again into the worker', async ({ page }) => {
  await countReads(page);
  await page.goto('/');
  const logs: string[] = [];
  page.on('console', message => logs.push(message.text()));
  const first = fitsCube(3), second = fitsCube(4);
  await page.locator('#web-file-input').setInputFiles([
    { name: 'a.fits', mimeType: 'application/octet-stream', buffer: first },
    { name: 'b.fits', mimeType: 'application/octet-stream', buffer: second },
  ]);
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect(page.locator('.dataset-overlay input[type=range]')).toHaveAttribute('max', '2');
  await page.getByRole('tab', { name: 'b.fits' }).click();
  await expect(page.locator('.dataset-overlay input[type=range]')).toHaveAttribute('max', '3');
  await page.getByRole('tab', { name: 'a.fits' }).click();
  await expect(page.locator('.dataset-overlay input[type=range]')).toHaveAttribute('max', '2');
  const slider = page.locator('.dataset-overlay input[type=range]');
  await slider.fill('2'); await slider.dispatchEvent('input');
  await expect.poll(() => pixel(page)).toEqual([21]);
  expect(logs.filter(line => /decoding locally/.test(line))).toEqual([]);
});

const block = (cards: string[], data = Buffer.alloc(0)) => {
  const text = [...cards, 'END'].map(card => card.padEnd(80)).join('');
  const pad = (length: number) => Math.ceil(length / 2880) * 2880;
  return Buffer.concat([Buffer.from(text.padEnd(pad(text.length)), 'latin1'), data, Buffer.alloc(pad(data.length) - data.length)]);
};
const card = (key: string, value: number) => `${key.padEnd(8)}= ${String(value).padStart(20)}`;

test('a gzip-compressed FITS cube opens and steps through its planes', async ({ page }) => {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'cube.fits.gz', mimeType: 'application/gzip', buffer: gzipSync(fitsCube(3)) });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => pixel(page)).toEqual([1]);
  const slider = page.locator('.dataset-overlay input[type=range]');
  for (const plane of [2, 1]) {
    await slider.fill(String(plane)); await slider.dispatchEvent('input');
    await expect.poll(() => pixel(page)).toEqual([10 * plane + 1]);
  }
});

// The control used to be rebuilt for each plane, which took the keyboard
// focus from the slider after one step.
test('the arrow keys keep stepping through a FITS cube', async ({ page }) => {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'cube.fits', mimeType: 'application/octet-stream', buffer: fitsCube(5) });
  await expect.poll(() => pixel(page)).toEqual([1]);
  const slider = page.locator('.dataset-overlay input[type=range]');
  await slider.focus();
  for (const plane of [1, 2, 3]) {
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => pixel(page)).toEqual([10 * plane + 1]);
    await expect(slider).toBeFocused();
  }
});

test('a large multi-extension FITS file reads only the image on screen', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__read = 0;
    const arrayBuffer = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () { (window as any).__read += this.size; return arrayBuffer.call(this); };
    const response = Response.prototype.arrayBuffer;
    Response.prototype.arrayBuffer = async function () {
      const bytes = await response.call(this);
      if (this.url.startsWith('blob:')) (window as any).__read += bytes.byteLength;
      return bytes;
    };
  });
  const [width, height] = [2048, 2048];
  const image = (value: number, name: string) => block(["XTENSION= 'IMAGE   '", card('BITPIX', 16), card('NAXIS', 2), card('NAXIS1', width),
    card('NAXIS2', height), card('PCOUNT', 0), card('GCOUNT', 1), `EXTNAME = '${name.padEnd(8)}'`], Buffer.alloc(width * height * 2, Buffer.from([0, value])));
  const file = Buffer.concat([block(['SIMPLE  =                    T', card('BITPIX', 8), card('NAXIS', 0)]),
    ...['SCI', 'ERR', 'DQ', 'AREA', 'WHT'].map((name, i) => image(i + 1, name))]);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'mef.fits', mimeType: 'application/octet-stream', buffer: file });
  await expect.poll(() => pixel(page)).toEqual([1]);
  const hdu = page.locator('.dataset-overlay select');
  await expect(hdu.locator('option')).toHaveCount(5);
  await expect(hdu.locator('option').nth(1)).toContainText('ERR');
  expect(await page.evaluate(() => (window as any).__read)).toBeLessThan(12e6);
  await hdu.selectOption({ index: 2 });
  await expect.poll(() => pixel(page)).toEqual([3]);
  expect(await page.evaluate(() => (window as any).__read)).toBeLessThan(21e6);
});

test('the readout names the position as DS9 counts it, and only for FITS', async ({ page }) => {
  await page.goto('/');
  const readout = page.locator('#web-status-size');
  const hoverCentre = async (file: string) => {
    await page.mouse.move(1, 1);
    await page.locator('#web-file-input').setInputFiles(file);
    await expect(page.locator('#web-status-size')).toHaveText(/^\d+x\d+$/);
    const box = (await page.locator('canvas:visible').first().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 3);
    await expect(readout).toHaveText(/^\d+x\d+ .+/);
    return (await readout.textContent())!;
  };
  // 500 x 400 pixels.
  const text = await hoverCentre('test-samples/display-defaults/galaxy-and-stars.fits');
  const [, x, y, fitsX, fitsY] = /^(\d+)x(\d+) \(FITS (\d+),(\d+)\) \d+/.exec(text)!.map(Number);
  expect([fitsX, fitsY]).toEqual([x + 1, 400 - y]);
  await page.reload();
  expect(await hoverCentre('test-samples/display-defaults/temperature-north-first.nc')).not.toContain('FITS');
});
