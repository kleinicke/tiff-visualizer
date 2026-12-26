import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const sample = (path: string) => readFileSync(join(__dirname, '../../test-samples', path));

/** Record what the page asks of its workers for codec files, and every read of a picked file. */
async function recordDecodes(page: Page) {
  await page.addInitScript(() => {
    const state = (window as any).__decodes = { sent: [] as any[], replies: [] as any[], reads: 0 };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (message?.format && message.buffer) {
        state.sent.push({ id: message.id, format: message.format, bytes: message.buffer.byteLength });
        this.addEventListener('message', event => {
          if (event.data?.id !== message.id || event.data.type) return;
          state.replies.push({ format: message.format, ok: event.data.ok, error: event.data.error, decodedWith: event.data.result?.decodedWith });
        }, { once: false });
      }
      return (post as any).call(this, message, ...rest);
    } as any;
    const readAsArrayBuffer = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function (blob: Blob) { state.reads++; return readAsArrayBuffer.call(this, blob); };
    const arrayBuffer = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () { if (this instanceof File) state.reads++; return arrayBuffer.call(this); };
    const fetch = window.fetch;
    window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
      if (String(input instanceof Request ? input.url : input).startsWith('blob:')) state.reads++;
      return fetch.call(this, input, init);
    };
  });
}

async function pixel(page: Page, x = 0, y = 0) {
  return page.evaluate(([x, y]) => new Promise<number[]>((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => reject(new Error('Pixel request timed out')), 5000);
    const listener = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.type !== 'automationResult' || message.id !== id) return;
      window.removeEventListener('__codecMessage', listener); clearTimeout(timer);
      if (message.error) reject(new Error(message.error));
      else resolve(message.result.values);
    };
    window.addEventListener('__codecMessage', listener);
    window.postMessage({ type: 'automationRequest', id, operation: 'pixel', args: { x, y } }, location.origin);
  }), [x, y]);
}

test.beforeEach(async ({ page }) => {
  await recordDecodes(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, set(factory) {
      Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, value: () => {
        const api = factory(); const post = api.postMessage;
        api.postMessage = (message: unknown) => {
          window.dispatchEvent(new CustomEvent('__codecMessage', { detail: message }));
          return post(message);
        };
        return api;
      } });
    } });
  });
});

async function open(page: Page, name: string, buffer: Buffer) {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/ready/);
}

const decodes = (page: Page) => page.evaluate(() => (window as any).__decodes);

// These files used to fail in the worker for want of a codec and then decode
// on the page's own thread, which stood still for that time.
for (const file of [
  'scientific/synthetic-ct-jpeg2000.dcm', 'scientific/synthetic-ct-htj2k.dcm', 'scientific/synthetic-ct-jpegls.dcm',
  'scientific/synthetic-ct-jpeglossless.dcm', 'scientific/synthetic-temperature-nc4.nc',
  'standalone_gray16.jxr', 'standalone_gray16.jp2', 'exr_htj2k_scanline_ht.exr',
  'jp2_u16.tif', 'jxr_u16.tif', 'lzma_u16.tif', 'lerc_masked_f32.tif',
]) {
  test(`${basename(file)} is decoded in the worker`, async ({ page }) => {
    const logs: string[] = [];
    page.on('console', message => logs.push(message.text()));
    await open(page, basename(file), sample(file));
    const { replies } = await decodes(page);
    expect(replies.at(-1)).toMatchObject({ ok: true });
    // A .jp2 always asks the page first, which may split it across the pool.
    if (file.endsWith('.jp2')) return;
    expect(logs.filter(line => /decoding locally|decoding on the main thread|main thread\)|falling back/.test(line))).toEqual([]);
  });
}

// The automatic range of a codec-module TIFF has always covered alpha too; it
// decides what the picture looks like, so neither the worker nor the strip
// pool may report another one.
test('a TIFF stack in a heavy codec keeps its automatic range on every page', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__stats = [];
    window.addEventListener('__codecMessage', event => {
      const message = (event as CustomEvent).detail;
      if (message.type === 'stats') (window as any).__stats.push([message.value.min, message.value.max]);
    });
  });
  const stats = () => page.evaluate(() => (window as any).__stats.at(-1));
  await open(page, 'stack.tif', sample('lzma_rgba_u16_pages.tif'));
  await expect.poll(stats).toEqual([100, 60000]);
  for (const index of [1, 2]) {
    await page.keyboard.press('BracketRight');
    await expect.poll(async () => (await pixel(page))[3]).toBe(60000 + index);
    await expect.poll(stats).toEqual([100 + index * 10, 60000 + index]);
  }
  // float32 rounds these samples; the range is of the stored ones.
  await open(page, 'stack.tif', sample('lzma_i32_pages.tif'));
  await expect.poll(stats).toEqual([-2000000001, 1937500062]);
  await page.keyboard.press('BracketRight');
  await expect.poll(async () => (await pixel(page))[0]).toBe(-2000000002);
  await expect.poll(stats).toEqual([-2000000002, 1937500061]);
});

test('stepping through a NetCDF-4 file reads it once and stays in the worker', async ({ page }) => {
  await open(page, 'stack.nc', sample('scientific/synthetic-stack-nc4.nc'));
  const first = (await pixel(page))[0];
  const reads = (await decodes(page)).reads;
  const sliders = page.locator('.dataset-overlay input[type=range]');
  await expect(sliders).toHaveCount(2);
  for (const [slider, value, expected] of [[0, 4, 4000], [1, 2, 4200], [0, 1, 1200], [1, 0, 1000], [0, 0, 0]]) {
    await sliders.nth(slider).fill(String(value)); await sliders.nth(slider).dispatchEvent('input');
    await expect.poll(async () => (await pixel(page))[0]).toBe(first + expected);
    await expect(page.locator('.dataset-overlay')).not.toHaveClass(/dataset-overlay--loading/);
  }
  // Dragging: every position overtakes the one before it.
  await sliders.nth(0).evaluate(async (input: HTMLInputElement) => {
    for (const time of [1, 2, 3, 4, 3, 2]) {
      input.value = String(time); input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  });
  await expect.poll(async () => (await pixel(page))[0]).toBe(first + 2000);
  await expect(page.locator('.dataset-overlay')).not.toHaveClass(/dataset-overlay--loading/);
  const after = await decodes(page);
  expect(after.reads).toBe(reads);
  expect(after.sent.slice(1).every((request: any) => request.bytes === 0)).toBe(true);
  expect(after.replies.every((reply: any) => reply.ok)).toBe(true);
});

/** `synthetic-ct-jpegls.dcm` with its frame stored `frames` times. */
function multiFrame(frames: number): Buffer {
  const file = sample('scientific/synthetic-ct-jpegls.dcm');
  const rows = file.indexOf(Buffer.from([0x28, 0x00, 0x10, 0x00, 0x55, 0x53]));
  const pixelData = file.lastIndexOf(Buffer.from([0xe0, 0x7f, 0x10, 0x00, 0x4f]));
  const table = pixelData + 12;
  const tableEnd = table + 8 + file.readUInt32LE(table + 4);
  const fragment = file.subarray(tableEnd, tableEnd + 8 + file.readUInt32LE(tableEnd + 4));
  const count = Buffer.from([0x28, 0x00, 0x08, 0x00, 0x49, 0x53, 2, 0, 0x30 + frames, 0x20]);
  return Buffer.concat([
    file.subarray(0, rows), count, file.subarray(rows, table),
    Buffer.from([0xfe, 0xff, 0x00, 0xe0, 0, 0, 0, 0]), ...Array(frames).fill(fragment),
    Buffer.from([0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0]),
  ]);
}

test('stepping through a JPEG-LS DICOM reads it once and stays in the worker', async ({ page }) => {
  await open(page, 'frames.dcm', multiFrame(4));
  const expected = await pixel(page, 5, 5);
  const before = await decodes(page);
  const slider = page.locator('.dataset-overlay input[type=range]').first();
  await expect(slider).toHaveAttribute('max', '3');
  for (const frame of [3, 1]) {
    const replies = (await decodes(page)).replies.length;
    await slider.fill(String(frame)); await slider.dispatchEvent('input');
    await expect.poll(async () => (await decodes(page)).replies.length).toBeGreaterThan(replies);
    expect(await pixel(page, 5, 5)).toEqual(expected);
  }
  const after = await decodes(page);
  expect(after.reads).toBe(before.reads);
  expect(after.sent.slice(1).every((request: any) => request.bytes === 0)).toBe(true);
  expect(after.replies.every((reply: any) => reply.ok)).toBe(true);
});

// Without the module the page reports the codec as before, never a hang.
test('a codec module that cannot be loaded ends in an error, not a hang', async ({ page }) => {
  await page.route(/codec-wasm.*\.wasm/, route => route.abort());
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'ct.dcm', mimeType: 'application/octet-stream', buffer: sample('scientific/synthetic-ct-jpegls.dcm') });
  await expect.poll(async () => (await decodes(page)).replies.at(-1)?.error ?? '').toContain('external-codec');
  await expect(page.locator('body')).toHaveClass(/error/);
});
