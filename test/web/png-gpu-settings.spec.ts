import { expect, test, type Page } from '@playwright/test';
import zlib from 'node:zlib';

import { automation, captureViewerMessages } from './viewer-automation';

/**
 * A PNG first painted from the browser's decode keeps that canvas's 2D
 * context. A range change then tried WebGL on the same canvas, failed and
 * switched the GPU renderer off for good without a word, so every later
 * change of a 5120² 16-bit PNG blocked the page for a quarter second on the
 * CPU; and once WebGL could draw, its canvas never replaced the native
 * image on screen. Settings renders of PNGs must stay on the GPU and be shown.
 */

function crcTable() {
  return Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
}
const CRC = crcTable();
function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
  return out;
}

/** An RGB gradient PNG; large enough for the 8-bit lazy native path. */
function rgbPng(bits: 8 | 16, width = 512, height = 384) {
  const bytes = bits / 8;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3 * bytes);
    for (let x = 0; x < width; x++) {
      const values = [x / (width - 1), y / (height - 1), ((x + y) % 64) / 63];
      values.forEach((v, c) => {
        const at = 1 + (x * 3 + c) * bytes;
        if (bits === 16) row.writeUInt16BE(Math.round(v * 65535), at); else row[at] = Math.round(v * 255);
      });
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = bits;
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Whether the shown image canvas is drawn by WebGL (a 2D canvas has no WebGL context). */
function shownCanvasUsesWebGL(page: Page, width: number) {
  return page.evaluate(width => {
    const shown = [...document.querySelectorAll('canvas')].filter(c => c.isConnected && c.width === width);
    return shown.length > 0 && shown.every(c => !!c.getContext('webgl2'));
  }, width);
}

for (const bits of [8, 16] as const) {
  test(`range changes of a ${bits}-bit PNG draw with WebGL`, async ({ page }) => {
    test.skip(!await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')), 'Requires WebGL2');
    await captureViewerMessages(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('#web-file-input').setInputFiles({ name: `gradient${bits}.png`, mimeType: 'image/png', buffer: rgbPng(bits) });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
    const max = bits === 16 ? 65535 : 255;
    for (const [name, settings] of [
      ['range', { normalization: { min: 0, max: max / 2, autoNormalize: false, gammaMode: false } }],
      ['another range', { normalization: { min: max / 4, max, autoNormalize: false, gammaMode: false } }],
    ] as const) {
      await automation(page, 'display', { settings });
      await expect.poll(() => shownCanvasUsesWebGL(page, 512), `${name}: drawn by WebGL`).toBe(true);
    }
    // The GPU-drawn image still reads back the stored samples.
    const pixel = (await automation(page, 'pixel', { x: 511, y: 0 })).values;
    expect(pixel).toEqual([max, 0, max]);
  });
}

/** Hide WebGL and WebGPU so the page renders on the CPU only. */
async function withoutGpu(page: Page) {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return /webgl|webgpu/i.test(type) ? null : (getContext as any).call(this, type, ...rest);
    } as typeof getContext;
    Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => undefined });
  });
}

/**
 * A colormap leaves a colour image's colours alone, which the CPU does with
 * per-sample tables. Re-rendering a 5120² RGB PNG that way blocked the page
 * for a quarter second per colormap; the GPU now draws through the same
 * tables and must paint exactly the CPU's bytes.
 */
for (const bits of [8, 16] as const) {
  test(`a colormap on a ${bits}-bit RGB PNG draws the CPU's bytes with WebGL`, async ({ browser }) => {
    test.setTimeout(90_000);
    const max = bits === 16 ? 65535 : 255;
    const steps = [
      { name: 'viridis full range', settings: { displayColormap: 'viridis', normalization: { min: 0, max, autoNormalize: false, gammaMode: false } } },
      { name: 'turbo narrow range', settings: { displayColormap: 'turbo', normalization: { min: Math.round(max / 7), max: Math.round(max / 1.7), autoNormalize: false, gammaMode: false } } },
      { name: 'gamma', settings: { displayColormap: 'viridis', normalization: { min: 0, max, autoNormalize: false, gammaMode: true }, gamma: { in: 1, out: 2.2 } } },
      { name: 'auto range', settings: { displayColormap: 'gray', normalization: { min: 0, max, autoNormalize: true, gammaMode: false } } },
    ];
    const captures: Record<string, string[]> = {};
    for (const gpu of [true, false]) {
      const page = await browser.newPage();
      if (gpu) {
        test.skip(!await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')), 'Requires WebGL2');
      } else {
        await withoutGpu(page);
      }
      await captureViewerMessages(page);
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await page.locator('#web-file-input').setInputFiles({ name: `gradient${bits}.png`, mimeType: 'image/png', buffer: rgbPng(bits) });
      await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
      captures[String(gpu)] = [];
      for (const step of steps) {
        await automation(page, 'display', { settings: step.settings });
        if (gpu) await expect.poll(() => shownCanvasUsesWebGL(page, 512), `${step.name}: drawn by WebGL`).toBe(true);
        captures[String(gpu)].push((await automation(page, 'capture')).png);
      }
      await page.close();
    }
    steps.forEach((step, i) => {
      expect(captures.true[i] === captures.false[i], `${step.name}: GPU bytes equal the CPU's`).toBe(true);
    });
  });
}
