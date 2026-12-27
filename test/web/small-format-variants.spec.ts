import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { encodePng, CHANNELS } = require('../lib/png-fixture.js');

async function open(page: Page, name: string, buffer: Buffer) {
  // A fresh page, so the state is this file's and not the previous one's.
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body'), name).toHaveClass(/(^|\s)(ready|error)(\s|$)/, { timeout: 20_000 });
  return page.evaluate(() => document.body.classList.contains('error') ? 'error' : 'ready');
}

const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;

const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const KIND: Record<number, string> = { 0: 'grey', 2: 'RGB', 3: 'palette', 4: 'grey and alpha', 6: 'RGBA' };

// 13 x 11 leaves incomplete bytes at the row ends and short interlace passes.
for (const [ctype, depths] of Object.entries(DEPTHS).map(([c, d]) => [Number(c), d] as const)) {
  test(`${KIND[ctype]} PNGs of every depth report the pixels they store`, async ({ page }) => {
    const problems = collectProblems(page);
    await captureViewerMessages(page);
    for (const depth of depths) for (const interlace of [false, true]) {
      const top = 2 ** depth - 1;
      const name = `${ctype}-${depth}${interlace ? '-interlaced' : ''}.png`;
      const isAlpha = (c: number) => (ctype === 4 && c === 1) || (ctype === 6 && c === 3);
      // Alpha stays above half, so the stored colour is still recoverable
      // where the browser decoded the file.
      const sample = (x: number, y: number, c: number) => isAlpha(c) ? top - ((x + y) % 5) : (x * 5 + y * 3 + (x & y) + c * 85) % (top + 1);
      const entry = (i: number) => [(i * 40) & 255, 255 - i, (i * 3) & 255];
      const palette = ctype === 3 ? Buffer.from(Array.from({ length: top + 1 }, (_, i) => entry(i)).flat()) : undefined;
      const png = Buffer.from(encodePng({ width: 13, height: 11, ctype, depth, interlace, palette, sample }));
      expect(await open(page, name, png), name).toBe('ready');
      for (const [x, y] of [[0, 0], [12, 0], [5, 3], [1, 7], [12, 10]]) {
        const stored = Array.from({ length: CHANNELS[ctype] }, (_, c) => sample(x, y, c));
        expect(await pixel(page, x, y), `${name} at ${x},${y}`).toEqual(ctype === 3 ? entry(stored[0]) : stored);
      }
    }
    expect(problems).toEqual([]);
  });
}

function bmp(width: number, height: number): Buffer {
  const stride = Math.ceil(width * 3 / 4) * 4;
  const file = Buffer.alloc(54 + stride * height, 90);
  file.fill(0, 0, 54);
  file.write('BM');
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(54, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(24, 28);
  return file;
}

function tga(width: number, height: number): Buffer {
  const file = Buffer.alloc(18 + width * height * 3, 90);
  file.fill(0, 0, 18);
  file[2] = 2;
  file.writeUInt16LE(width, 12);
  file.writeUInt16LE(height, 14);
  file[16] = 24;
  file[17] = 0x20;
  return file;
}

test('damaged BMP, TGA and WebP files end in an image or an error, and the next file opens', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  const patched = (source: Buffer, edit: (out: Buffer) => void) => { const out = Buffer.from(source); edit(out); return out; };
  const webp = fs.readFileSync('test-samples/e2e/pattern.webp');
  const [bitmap, targa] = [bmp(40, 30), tga(40, 30)];
  await captureViewerMessages(page);
  for (const [name, expected, buffer] of [
    // A browser shows a bitmap without pixels as a blank image.
    ['header-only.bmp', 'error', bitmap.subarray(0, 54)],
    ['pixels-past-end.bmp', 'error', patched(bitmap, b => b.writeUInt32LE(0x7fffffff, 10))],
    ['huge.bmp', 'error', patched(bitmap, b => { b.writeInt32LE(60000, 18); b.writeInt32LE(60000, 22); })],
    ['no-width.bmp', 'error', patched(bitmap, b => b.writeInt32LE(0, 18))],
    ['bad-depth.bmp', 'error', patched(bitmap, b => b.writeUInt16LE(7, 28))],
    ['header-only.tga', 'error', targa.subarray(0, 18)],
    ['huge.tga', 'error', patched(targa, b => { b.writeUInt16LE(65535, 12); b.writeUInt16LE(65535, 14); })],
    ['no-width.tga', 'error', patched(targa, b => b.writeUInt16LE(0, 12))],
    ['bad-depth.tga', 'error', patched(targa, b => { b[16] = 7; })],
    ['bad-type.tga', 'error', patched(targa, b => { b[2] = 77; })],
    ['header-only.webp', 'error', webp.subarray(0, 24)],
    ['wrong-size.webp', 'ready', patched(webp, b => b.writeUInt32LE(0x7fffffff, 4))],
  ] as const) {
    expect(await open(page, name, buffer), name).toBe(expected);
    if (expected === 'error') { await expect(page.locator('.image-load-error'), name).not.toBeEmpty(); }
  }
  expect(await open(page, 'good.bmp', bitmap)).toBe('ready');
  expect(await pixel(page, 39, 29)).toEqual([90, 90, 90]);
  expect(problems).toEqual([]);
});
