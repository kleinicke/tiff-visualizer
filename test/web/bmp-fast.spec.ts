import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

/**
 * `media/modules/bmp-fast.ts` reads 24-bit BMP rows itself instead of letting
 * the browser decode, draw and read the image back. Its RGBA must equal what
 * Chromium's getImageData returns for the same file, for every row padding,
 * both row orders and the header variants it accepts. The other layouts are
 * read in Rust (`crates/image-decoders/src/formats/bmp.rs`), which must equal
 * the browser too; only files that need colour conversion are left to it.
 */

type Variant = { width: number; height: number; topDown: boolean; header: 40 | 108 | 124; colorSpace?: number; bitCount?: number };

function makeBmp(seed: number, v: Variant): Buffer {
  let state = seed;
  const next = () => { state = (state * 1103515245 + 12345) >>> 0; return state >>> 24; };
  const bitCount = v.bitCount ?? 24;
  const rowBytes = Math.ceil(v.width * bitCount / 8 / 4) * 4;
  const pixelOffset = 14 + v.header;
  const file = Buffer.alloc(pixelOffset + rowBytes * v.height);
  file.write('BM', 0, 'latin1');
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(pixelOffset, 10);
  file.writeUInt32LE(v.header, 14);
  file.writeInt32LE(v.width, 18);
  file.writeInt32LE(v.topDown ? -v.height : v.height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(bitCount, 28);
  file.writeUInt32LE(0, 30);
  file.writeUInt32LE(rowBytes * v.height, 34);
  if (v.header > 40) file.writeUInt32LE(v.colorSpace ?? 0x73524742, 14 + 56);
  for (let row = 0; row < v.height; row++) {
    for (let x = 0; x < rowBytes; x++) file[pixelOffset + row * rowBytes + x] = x < v.width * bitCount / 8 ? next() : 0;
  }
  return file;
}

test('direct 24-bit BMP decoding matches the browser byte for byte', async ({ page }) => {
  const moduleSource = fs.readFileSync(path.resolve('out/media/modules/bmp-fast.js'), 'utf8');
  const variants: Variant[] = [];
  for (const width of [1, 2, 3, 4, 5, 6, 7, 8, 9, 37]) {
    for (const topDown of [false, true]) variants.push({ width, height: 1 + (width * 7) % 11, topDown, header: 40 });
  }
  variants.push({ width: 13, height: 9, topDown: false, header: 108 });
  variants.push({ width: 13, height: 9, topDown: true, header: 124, colorSpace: 0x57696e20 });
  // Declined: a 32-bit image and a calibrated colour space.
  variants.push({ width: 12, height: 5, topDown: false, header: 40, bitCount: 32 });
  variants.push({ width: 12, height: 5, topDown: false, header: 124, colorSpace: 0 });
  const files = variants.map((variant, index) => [...makeBmp(index + 1, variant)]);

  await page.setContent('<!doctype html><title>bmp</title>');
  const results = await page.evaluate(async ({ moduleSource, files }) => {
    const url = URL.createObjectURL(new Blob([moduleSource], { type: 'text/javascript' }));
    const { decodeBmp24 } = await import(url);
    const out: { handled: boolean; equal: boolean; first: number }[] = [];
    for (const bytes of files) {
      const buffer = new Uint8Array(bytes).buffer;
      const direct = decodeBmp24(buffer);
      const image = new Image();
      image.src = URL.createObjectURL(new Blob([buffer], { type: 'image/bmp' }));
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(image, 0, 0);
      const browser = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!direct) { out.push({ handled: false, equal: true, first: -1 }); continue; }
      let first = -1;
      if (direct.data.length !== browser.length) first = 0;
      else for (let i = 0; i < browser.length; i++) if (direct.data[i] !== browser[i]) { first = i; break; }
      out.push({ handled: true, equal: first < 0, first });
    }
    return out;
  }, { moduleSource, files });

  results.forEach((result, index) => {
    const variant = variants[index];
    const declined = (variant.bitCount ?? 24) !== 24 || variant.colorSpace === 0;
    expect(result.handled, JSON.stringify(variant)).toBe(!declined);
    expect(result.equal, `${JSON.stringify(variant)}: first differing byte ${result.first}`).toBe(true);
  });
});

/** A BMP with an explicit colour table, masks and pixel stream. */
function bmp(width: number, height: number, bits: number, pixels: Buffer, options: {
  compression?: number; table?: Buffer; masks?: number[]; header?: 12 | 40 | 52 | 56 | 108 | 124;
} = {}): Buffer {
  const { compression = 0, table = Buffer.alloc(0), masks = [], header = 40 } = options;
  const info = Buffer.alloc(header);
  info.writeUInt32LE(header, 0);
  if (header === 12) {
    info.writeUInt16LE(width, 4);
    info.writeUInt16LE(height, 6);
    info.writeUInt16LE(1, 8);
    info.writeUInt16LE(bits, 10);
  } else {
    info.writeInt32LE(width, 4);
    info.writeInt32LE(height, 8);
    info.writeUInt16LE(1, 12);
    info.writeUInt16LE(bits, 14);
    info.writeUInt32LE(compression, 16);
    if (table.length) info.writeUInt32LE(table.length / 4, 32);
  }
  if (header >= 108) info.writeUInt32LE(0x73524742, 56);
  const stored = Buffer.alloc(masks.length * 4);
  masks.forEach((mask, index) => stored.writeUInt32LE(mask >>> 0, index * 4));
  let after = Buffer.alloc(0);
  if (header === 40) after = stored;
  else stored.copy(info, 40);
  const start = Buffer.alloc(14);
  start.write('BM', 0, 'latin1');
  start.writeUInt32LE(14 + header + after.length + table.length, 10);
  const file = Buffer.concat([start, info, after, table, pixels]);
  file.writeUInt32LE(file.length, 2);
  return file;
}

const noise = (length: number, seed: number) => {
  let state = seed;
  return Buffer.from(Array.from({ length }, () => (state = (state * 1103515245 + 12345) >>> 0) >>> 24));
};
const rowBytes = (width: number, bits: number) => Math.ceil(width * bits / 32) * 4;
/** Every 16-bit value once, so each channel's scaling is compared in full. */
const allWords = Buffer.from(Uint16Array.from({ length: 65536 }, (_, value) => value).buffer);

function otherLayouts(): Record<string, Buffer> {
  const files: Record<string, Buffer> = {};
  for (const bits of [1, 2, 4, 8]) {
    const table = noise(4 << bits, bits);
    for (const height of [5, -5]) {
      files[`${bits}-bit palette, height ${height}`] = bmp(13, height, bits, noise(rowBytes(13, bits) * 5, 3), { table });
    }
    // Chromium takes 2-bit pixels only with the longer headers.
    if (bits !== 2) files[`${bits}-bit OS/2 palette`] = bmp(13, 5, bits, noise(rowBytes(13, bits) * 5, 4), { table: noise(3 << bits, 9), header: 12 });
  }
  files['palette shorter than the indices'] = bmp(16, 16, 8, noise(256, 5), { table: noise(40, 6) });
  files['16-bit 5-5-5'] = bmp(256, 256, 16, allWords);
  files['16-bit 5-6-5'] = bmp(256, 256, 16, allWords, { compression: 3, masks: [0xf800, 0x7e0, 0x1f] });
  files['16-bit 4-4-4-4'] = bmp(256, 256, 16, allWords, { compression: 3, masks: [0xf00, 0xf0, 0xf, 0], header: 56 });
  files['32-bit, unused byte zero'] = bmp(3, 2, 32, Buffer.from(noise(24, 7).map((v, i) => i % 4 === 3 ? 0 : v)));
  files['32-bit, unused byte set'] = bmp(3, 2, 32, noise(24, 8));
  files['32-bit RGBX masks'] = bmp(5, 3, 32, noise(60, 9), { compression: 3, masks: [0xff, 0xff00, 0xff0000] });
  files['32-bit 10-10-10 masks'] = bmp(64, 64, 32, noise(16384, 10), { compression: 3, masks: [0x3ff00000, 0xffc00, 0x3ff] });
  const argb = [0xff0000, 0xff00, 0xff, 0xff000000];
  files['32-bit alpha 0 or 255'] = bmp(4, 4, 32, Buffer.from(noise(64, 12).map((v, i) => i % 4 === 3 ? (v & 1) * 255 : v)), { compression: 3, masks: argb, header: 108 });
  const table = noise(1024, 13);
  files['RLE8'] = bmp(7, 3, 8, Buffer.from([7, 5, 0, 0, 0, 5, 1, 2, 3, 4, 5, 0, 2, 9, 0, 0, 3, 8, 4, 7, 0, 1]), { compression: 1, table });
  files['RLE8 with skipped pixels'] = bmp(7, 3, 8, Buffer.from([2, 5, 0, 2, 2, 1, 3, 9, 0, 1]), { compression: 1, table });
  files['RLE4'] = bmp(7, 2, 4, Buffer.from([7, 0x12, 0, 0, 0, 3, 0x45, 0x60, 4, 0x89, 0, 1]), { compression: 2, table: noise(64, 14) });
  return files;
}

test('Rust BMP decoding matches the browser for every other layout', async ({ page }) => {
  const root = path.resolve('media/wasm');
  await page.setContent('<!doctype html><title>bmp</title>');
  await page.evaluate(async ({ glue, module }) => {
    const wasm = await import(URL.createObjectURL(new Blob([glue], { type: 'text/javascript' })));
    wasm.initSync({ module: Uint8Array.from(atob(module), char => char.charCodeAt(0)) });
    (globalThis as any).decodeBmp = wasm.decode_bmp_rgba;
  }, {
    glue: fs.readFileSync(path.join(root, 'tiff-wasm.js'), 'utf8'),
    module: fs.readFileSync(path.join(root, 'tiff-wasm.wasm')).toString('base64'),
  });
  for (const [name, file] of Object.entries(otherLayouts())) {
    const [browser, decoded] = await page.evaluate(async base64 => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const decoded: number[] = [...(globalThis as any).decodeBmp(bytes).take_rgba()];
      const image = new Image();
      image.src = `data:image/bmp;base64,${base64}`;
      try { await image.decode(); } catch { return [null, decoded]; }
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      return [[...context.getImageData(0, 0, canvas.width, canvas.height).data], decoded];
    }, file.toString('base64'));
    expect(browser, `${name}: the browser reads it`).not.toBeNull();
    // A pixel without opacity has no colour in the browser's canvas.
    const visible = (data: ArrayLike<number>) => Array.from(data, (value, i) => data[i | 3] === 0 ? 0 : value);
    const rust = visible(decoded!);
    const expected = visible(browser!);
    const first = expected.findIndex((value, index) => value !== rust[index]);
    expect.soft(rust.length, name).toBe(expected.length);
    expect.soft(first, `${name}: first differing byte, ${rust.slice(first & ~3, (first & ~3) + 4)} for ${expected.slice(first & ~3, (first & ~3) + 4)}`).toBe(-1);
  }
});

test('the viewer reads a grey-palette BMP as one channel', async ({ page }, testInfo) => {
  const file = testInfo.outputPath('grey.bmp');
  const table = Buffer.from(Array.from({ length: 256 }, (_, v) => [v, v, v, 0]).flat());
  fs.writeFileSync(file, bmp(32, 8, 8, noise(256, 15), { table }));
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, file);
  expect(inspect).toMatchObject({ width: 32, height: 8, channels: 1, typeMax: 255 });
  // The first stored row is the bottom one.
  expect((await automation(page, 'pixel', { x: 0, y: 7 })).values).toEqual([noise(256, 15)[0]]);
});

test('the viewer opens a 24-bit BMP', async ({ page }, testInfo) => {
  const file = testInfo.outputPath('direct.bmp');
  fs.writeFileSync(file, makeBmp(7, { width: 37, height: 21, topDown: false, header: 40 }));
  const formats: string[] = [];
  page.on('console', message => { if (message.text().includes('[Perf] Web Image')) formats.push(message.text()); });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(file);
  await expect.poll(() => formats.length, { timeout: 15000 }).toBeGreaterThan(0);
  await expect(page.locator('body')).toHaveClass(/ready/);
});
