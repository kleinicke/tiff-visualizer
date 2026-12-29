import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const WIDTH = 256, HEIGHT = 256, PAGES = 6, ROWS_PER_STRIP = 32;
/** Pages of the stack that is large enough to open by ranges (over 8 MiB). */
const BIG = 1024;

/**
 * Uncompressed u16 stack, each page's IFD followed by its strips. Page
 * `damaged`, if given, points its strips past the end of the file.
 */
function stack(damaged = -1, WIDTH = 256, HEIGHT = 256): Uint8Array {
  const strips = HEIGHT / ROWS_PER_STRIP, stripBytes = WIDTH * ROWS_PER_STRIP * 2;
  const tagCount = 10, ifdBytes = 2 + tagCount * 12 + 4, arrays = strips * 8;
  const pageBytes = ifdBytes + arrays + strips * stripBytes;
  const bytes = new Uint8Array(8 + PAGES * pageBytes);
  const view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0]); view.setUint32(4, 8, true);
  for (let page = 0; page < PAGES; page++) {
    const ifd = 8 + page * pageBytes, offsets = ifd + ifdBytes, counts = offsets + strips * 4, data = counts + strips * 4;
    const tags = [
      [256, 4, 1, WIDTH], [257, 4, 1, HEIGHT], [258, 3, 1, 16], [259, 3, 1, 1], [262, 3, 1, 1],
      [273, 4, strips, offsets], [277, 3, 1, 1], [278, 4, 1, ROWS_PER_STRIP], [279, 4, strips, counts], [339, 3, 1, 1],
    ];
    view.setUint16(ifd, tagCount, true);
    tags.forEach(([tag, type, count, value], i) => {
      const at = ifd + 2 + i * 12;
      view.setUint16(at, tag, true); view.setUint16(at + 2, type, true);
      view.setUint32(at + 4, count, true);
      if (type === 3 && count === 1) view.setUint16(at + 8, value, true); else view.setUint32(at + 8, value, true);
    });
    view.setUint32(ifd + 2 + tagCount * 12, page + 1 < PAGES ? ifd + pageBytes : 0, true);
    for (let s = 0; s < strips; s++) {
      view.setUint32(offsets + s * 4, page === damaged ? 0x7fff0000 : data + s * stripBytes, true);
      view.setUint32(counts + s * 4, stripBytes, true);
    }
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
      view.setUint16(data + (y * WIDTH + x) * 2, page * 1000 + ((y * 7 + x) & 255), true);
    }
  }
  return bytes;
}

/** The first `stack()` with every strip Deflate-compressed, packed page by page. */
function deflateStack(): Uint8Array {
  const raw = Buffer.from(stack());
  const strips = HEIGHT / ROWS_PER_STRIP, ifdBytes = 2 + 10 * 12 + 4;
  const parts: Buffer[] = [raw.subarray(0, 8)];
  let at = 8;
  for (let page = 0, ifd = 8; page < PAGES; page++) {
    const head = Buffer.from(raw.subarray(ifd, ifd + ifdBytes + strips * 8));
    const next = raw.readUInt32LE(ifd + ifdBytes - 4);
    const data = Array.from({ length: strips }, (_, s) => {
      const offset = raw.readUInt32LE(ifd + ifdBytes + s * 4);
      return deflateSync(raw.subarray(offset, offset + WIDTH * ROWS_PER_STRIP * 2));
    });
    head.writeUInt16LE(8, 2 + 3 * 12 + 8); // Compression: Deflate
    head.writeUInt32LE(at + ifdBytes, 2 + 5 * 12 + 8);
    head.writeUInt32LE(at + ifdBytes + strips * 4, 2 + 8 * 12 + 8);
    let offset = at + head.length;
    data.forEach((strip, s) => {
      head.writeUInt32LE(offset, ifdBytes + s * 4);
      head.writeUInt32LE(strip.length, ifdBytes + strips * 4 + s * 4);
      offset += strip.length;
    });
    head.writeUInt32LE(next ? offset : 0, ifdBytes - 4);
    parts.push(head, ...data);
    at = offset; ifd = next;
  }
  return Buffer.concat(parts);
}

async function pixel(page: Page, x: number, y: number) {
  return page.evaluate(({ x, y }) => new Promise<number[]>((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => reject(new Error('Pixel request timed out')), 5000);
    const listener = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.type !== 'automationResult' || message.id !== id) return;
      window.removeEventListener('__pageRangeMessage', listener); clearTimeout(timer);
      if (message.error) reject(new Error(message.error)); else resolve(message.result.values);
    };
    window.addEventListener('__pageRangeMessage', listener);
    window.postMessage({ type: 'automationRequest', id, operation: 'pixel', args: { x, y } }, location.origin);
  }), { x, y });
}

async function captureMessages(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, set(factory) {
      Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, value: () => {
        const api = factory(); const post = api.postMessage;
        api.postMessage = (message: unknown) => {
          window.dispatchEvent(new CustomEvent('__pageRangeMessage', { detail: message }));
          return post(message);
        };
        return api;
      } });
    } });
    const slice = Blob.prototype.slice;
    (window as any).__reads = [];
    Blob.prototype.slice = function (start?: number, end?: number, type?: string) {
      if (this instanceof File) (window as any).__reads.push((end ?? this.size) - (start ?? 0));
      return slice.call(this, start, end, type);
    };
    // Whole-file reads, which take no slice.
    for (const method of ['arrayBuffer', 'stream', 'bytes'] as const) {
      const original = (Blob.prototype as any)[method];
      if (!original) continue;
      (Blob.prototype as any)[method] = function (this: Blob, ...args: unknown[]) {
        if (this instanceof File) (window as any).__reads.push(this.size);
        return original.apply(this, args);
      };
    }
    // ...and the viewer fetching the picked file's blob URL whole.
    const fetch = window.fetch;
    window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
      if (String(input instanceof Request ? input.url : input).startsWith('blob:')) (window as any).__reads.push(Infinity);
      return fetch.call(this, input, init);
    };
    const readAsArrayBuffer = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function (blob: Blob) {
      if (blob instanceof File) (window as any).__reads.push(blob.size);
      return readAsArrayBuffer.call(this, blob);
    };
  });
}

test('a released multi-page stack reads later pages by byte range', async ({ page }) => {
  await captureMessages(page);
  await page.goto('/');
  const file = stack();
  await page.locator('#web-file-input').setInputFiles({ name: 'stack.tif', mimeType: 'image/tiff', buffer: Buffer.from(file) });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => pixel(page, 3, 2)).toEqual([(2 * 7 + 3) & 255]);
  await page.evaluate(() => { (window as any).__reads = []; });
  for (let index = 1; index < PAGES; index++) {
    await page.keyboard.press('BracketRight');
    await expect.poll(() => pixel(page, 5, 9)).toEqual([index * 1000 + ((9 * 7 + 5) & 255)]);
    expect(await pixel(page, WIDTH - 1, HEIGHT - 1)).toEqual([index * 1000 + (((HEIGHT - 1) * 7 + WIDTH - 1) & 255)]);
  }
  await page.keyboard.press('BracketLeft');
  await expect.poll(() => pixel(page, 5, 9)).toEqual([(PAGES - 2) * 1000 + ((9 * 7 + 5) & 255)]);
  // After the first page the stack keeps only its directory: no step reads the whole file.
  const reads: number[] = await page.evaluate(() => (window as any).__reads);
  expect(reads.length).toBeGreaterThan(0);
  expect(Math.max(...reads)).toBeLessThan(file.length / 2);
});

// Pages too small for the parallel decoder used to fetch the whole file again
// and send a copy of it to the decode worker, on every step.
test('a released stack of small compressed pages reads later pages by byte range', async ({ page }) => {
  await captureMessages(page);
  await page.goto('/');
  const file = deflateStack();
  await page.locator('#web-file-input').setInputFiles({ name: 'stack.tif', mimeType: 'image/tiff', buffer: Buffer.from(file) });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => pixel(page, 3, 2)).toEqual([(2 * 7 + 3) & 255]);
  await page.evaluate(() => { (window as any).__reads = []; });
  for (let index = 1; index < PAGES; index++) {
    await page.keyboard.press('BracketRight');
    await expect.poll(() => pixel(page, 5, 9)).toEqual([index * 1000 + ((9 * 7 + 5) & 255)]);
    expect(await pixel(page, WIDTH - 1, HEIGHT - 1)).toEqual([index * 1000 + (((HEIGHT - 1) * 7 + WIDTH - 1) & 255)]);
  }
  await page.keyboard.press('BracketLeft');
  await expect.poll(() => pixel(page, 5, 9)).toEqual([(PAGES - 2) * 1000 + ((9 * 7 + 5) & 255)]);
  const reads: number[] = await page.evaluate(() => (window as any).__reads);
  expect(reads.length).toBeGreaterThan(0);
  expect(Math.max(...reads)).toBeLessThan(file.length / 2);
});

// The first page and pages decoded by one pool worker must agree on
// the display range. Keep alpha in the picker and out of RGB contrast.
test('a small LZMA stack keeps its automatic range on every page', async ({ page }) => {
  await captureMessages(page);
  await page.addInitScript(() => {
    window.addEventListener('__pageRangeMessage', event => {
      const message = (event as CustomEvent).detail;
      if (message.type === 'stats') (window as any).__range = [message.value.min, message.value.max];
    });
  });
  const range = () => page.evaluate(() => (window as any).__range);
  const open = async (name: string) => {
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'stack.tif', mimeType: 'image/tiff', buffer: readFileSync(join(__dirname, '../../test-samples', name)) });
    await expect(page.locator('body')).toHaveClass(/ready/);
  };
  await open('lzma_rgba_u16_pages.tif');
  // Each 8 x 8 page has an RGB ramp and constant high alpha.
  let current = 0;
  for (const index of [0, 1, 2, 1, 0]) {
    if (index !== current) await page.keyboard.press(index > current ? 'BracketRight' : 'BracketLeft');
    current = index;
    const min = 100 + index * 10, max = min + 63, alpha = 60000 + index;
    await expect.poll(() => pixel(page, 0, 0)).toEqual([min, min, min, alpha]);
    expect(await pixel(page, 7, 7)).toEqual([max, max, max, alpha]);
    await expect.poll(range).toEqual([min, max]);
  }
  // float32 rounds these samples; the range is of the stored ones.
  await open('lzma_i32_pages.tif');
  await expect.poll(range).toEqual([-2000000001, 1937500062]);
  await page.keyboard.press('BracketRight');
  await expect.poll(async () => (await pixel(page, 0, 0))[0]).toBe(-2000000002);
  await expect.poll(range).toEqual([-2000000002, 1937500061]);
});

// A stack with one damaged page: that page shows its error, automation reports
// that error instead of "no pixel data", and the pages around it still open.
test('a damaged page fails alone', async ({ page }) => {
  await captureMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'stack.tif', mimeType: 'image/tiff', buffer: Buffer.from(stack(2)) });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await page.keyboard.press('BracketRight');
  await expect.poll(() => pixel(page, 5, 9)).toEqual([1000 + ((9 * 7 + 5) & 255)]);
  await page.keyboard.press('BracketRight');
  await expect(page.locator('body')).toHaveClass(/(^|\s)error(\s|$)/);
  await expect(pixel(page, 5, 9)).rejects.toThrow(/data ends early/);
  await page.keyboard.press('BracketRight');
  await expect.poll(() => pixel(page, 5, 9).catch(() => null)).toEqual([3000 + ((9 * 7 + 5) & 255)]);
  await page.keyboard.press('BracketLeft');
  await page.keyboard.press('BracketLeft');
  await expect.poll(() => pixel(page, 5, 9).catch(() => null)).toEqual([1000 + ((9 * 7 + 5) & 255)]);
});

// A large stack picked from disk opens without reading the whole file: its
// directories and the first page come by range, and so does every later page.
test('a large multi-page stack opens by byte range', async ({ page }) => {
  await captureMessages(page);
  await page.goto('/');
  const file = stack(-1, BIG, BIG);
  expect(file.length).toBeGreaterThan(8 * 1024 * 1024);
  await page.locator('#web-file-input').setInputFiles({ name: 'big-stack.tif', mimeType: 'image/tiff', buffer: Buffer.from(file) });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => pixel(page, 3, 2)).toEqual([(2 * 7 + 3) & 255]);
  expect(await pixel(page, BIG - 1, BIG - 1)).toEqual([((BIG - 1) * 7 + BIG - 1) & 255]);
  for (let index = 1; index < PAGES; index++) {
    await page.keyboard.press('BracketRight');
    await expect.poll(() => pixel(page, 5, 9)).toEqual([index * 1000 + ((9 * 7 + 5) & 255)]);
  }
  await page.keyboard.press('BracketLeft');
  await expect.poll(() => pixel(page, 5, 9)).toEqual([(PAGES - 2) * 1000 + ((9 * 7 + 5) & 255)]);
  const reads: number[] = await page.evaluate(() => (window as any).__reads);
  expect(reads.length).toBeGreaterThan(0);
  expect(Math.max(...reads)).toBeLessThan(file.length / 2);
});

test('a large multi-page stack opens by byte range in the JetBrains host', async ({ page }) => {
  await captureMessages(page);
  const file = Buffer.from(stack(-1, BIG, BIG));
  expect(file.length).toBeGreaterThan(8 * 1024 * 1024);
  // The IDE server's selected file, as ViewerServer serves it: ranges with an ETag.
  const served: number[] = [];
  await page.route('**/filename', route => route.fulfill({ body: 'big-stack.tif', contentType: 'text/plain' }));
  await page.route('**/source', route => {
    const range = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range || '');
    if (!range) {
      served.push(file.length);
      return route.fulfill({ body: file, headers: { ETag: '"stack"', 'Content-Length': String(file.length) } });
    }
    const start = Number(range[1]), end = Math.min(Number(range[2]), file.length - 1);
    served.push(end - start + 1);
    return route.fulfill({
      status: 206, body: file.subarray(start, end + 1),
      headers: { ETag: '"stack"', 'Content-Range': `bytes ${start}-${end}/${file.length}`, 'Content-Length': String(end - start + 1) },
    });
  });
  await page.goto('/?host=jetbrains');
  await page.waitForFunction(() => (window as any).scientificImageHost);
  await page.evaluate(() => (window as any).scientificImageHost.openSelectedFile());
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => pixel(page, 3, 2)).toEqual([(2 * 7 + 3) & 255]);
  expect(await pixel(page, BIG - 1, BIG - 1)).toEqual([((BIG - 1) * 7 + BIG - 1) & 255]);
  // The first page showed after reading its own strips and the directories.
  expect(served.reduce((sum, bytes) => sum + bytes, 0)).toBeLessThan(file.length / 2);
  for (let index = 1; index < PAGES; index++) {
    await page.keyboard.press('BracketRight');
    await expect.poll(() => pixel(page, 5, 9)).toEqual([index * 1000 + ((9 * 7 + 5) & 255)]);
  }
  expect(Math.max(...served)).toBeLessThan(file.length / 2);
});
