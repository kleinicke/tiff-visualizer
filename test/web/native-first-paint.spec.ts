import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { encodePng, withChunks } = require('../lib/png-fixture.js');

/**
 * In VS Code the page bootstrap paints PNG/JPEG/WebP/AVIF/BMP/ICO with a
 * native <img> before the viewer starts, and the processors adopt that
 * element (`media/modules/bootstrap-image.ts`) instead of loading the file a
 * second time. The standalone viewer has no bootstrap, so this simulates it:
 * the file's blob URL also gets an <img>, published as the bootstrap's
 * `nativeImage`. Every readout must equal the plain load's: what is inspected,
 * pixel values (alpha included) and region statistics.
 */

async function request(page: Page, operation: string, args: Record<string, unknown> = {}) {
  return page.evaluate(({ operation, args }) => new Promise<Record<string, any>>((resolve, reject) => {
    const id = crypto.randomUUID();
    const receive = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.type === 'automationResult' && message.id === id) {
        clearTimeout(timer); window.removeEventListener('__testViewerMessage', receive); resolve(message);
      }
    };
    const timer = setTimeout(() => { window.removeEventListener('__testViewerMessage', receive); reject(new Error('No automation response')); }, 5000);
    window.addEventListener('__testViewerMessage', receive);
    window.postMessage({ type: 'automationRequest', id, operation, args }, location.origin);
  }), { operation, args });
}

async function captureViewerMessages(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, set(factory) {
      Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, value: () => {
        const api = factory();
        const post = api.postMessage;
        api.postMessage = (message: unknown) => {
          window.dispatchEvent(new CustomEvent('__testViewerMessage', { detail: message }));
          return post(message);
        };
        return api;
      } });
    } });
  });
}

async function simulateNativeFirstPaint(page: Page) {
  await page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (object: Blob | MediaSource) => {
      const url = create(object);
      if (object instanceof File && /\.(png|jpe?g|webp|avif|bmp|ico)$/i.test(object.name)) {
        const image = document.createElement('img');
        image.id = 'native-fast-preview';
        image.className = 'scale-to-fit';
        image.src = url;
        document.body.appendChild(image);
        (window as any).__tiffVisualizerBootstrap = { nativeImage: image, visibleTotalMs: null };
        (window as any).__nativeAdoptions = ((window as any).__nativeAdoptions || 0) + 1;
      }
      return url;
    };
  });
}

function makeBmp(width: number, height: number): Buffer {
  const rowBytes = Math.ceil(width * 3 / 4) * 4;
  const file = Buffer.alloc(54 + rowBytes * height);
  file.write('BM', 0, 'latin1');
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(54, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(24, 28);
  for (let y = 0; y < height; y++) for (let x = 0; x < width * 3; x++) file[54 + y * rowBytes + x] = (x * 37 + y * 11) & 255;
  return file;
}

async function readouts(page: Page, file: string) {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(file);
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(async () => (await request(page, 'inspect')).result?.width ?? 0).toBeGreaterThan(0);
  const inspect = (await request(page, 'inspect')).result;
  const { width, height } = inspect;
  const pixels = [];
  for (const [fx, fy] of [[0, 0], [0.5, 0.5], [0.99, 0.01], [0.3, 0.8], [1, 1]]) {
    const x = Math.min(width - 1, Math.floor(fx * width)), y = Math.min(height - 1, Math.floor(fy * height));
    pixels.push((await request(page, 'pixel', { x, y })).result);
  }
  const region = (await request(page, 'region', { x: 0, y: 0, width, height })).result;
  // ROI ids are random per request, blob URLs per page.
  return JSON.parse(JSON.stringify({ inspect, pixels, region }, (key, value) => key === 'roiId' || key === 'src' ? undefined : value));
}

test('adopting the native first-paint image keeps every readout', async ({ page, browser }, testInfo) => {
  test.setTimeout(120000);
  // Encoded by Chromium from a canvas with translucent pixels.
  await page.goto('/');
  const encoded = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 61; canvas.height = 47;
    const ctx = canvas.getContext('2d')!;
    const data = ctx.createImageData(61, 47);
    for (let i = 0; i < data.data.length; i++) data.data[i] = (i * 73 + (i >> 7) * 29) & 255;
    for (let i = 3; i < data.data.length; i += 16) data.data[i] = 255;
    ctx.putImageData(data, 0, 0);
    const out: Record<string, string> = {};
    for (const [name, type] of [['rgba.png', 'image/png'], ['photo.jpg', 'image/jpeg'], ['rgba.webp', 'image/webp']]) {
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), type, 0.9));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      out[name] = btoa(binary);
    }
    return out;
  });
  const files = [path.resolve('test-samples/png_u8_rgb.png'), path.resolve('test-samples/png_u16_gray.png')];
  const { encodePng } = require('../lib/png-fixture.js');
  const transparent = testInfo.outputPath('gray-trns.png');
  fs.writeFileSync(transparent, encodePng({ width: 61, height: 47, depth: 8, ctype: 0,
    trns: Buffer.from([0, 3]), sample: (x: number) => x + 3 }));
  files.push(transparent);
  for (const [name, base64] of Object.entries(encoded)) {
    const file = testInfo.outputPath(name);
    fs.writeFileSync(file, Buffer.from(base64, 'base64'));
    files.push(file);
  }
  const bmp = testInfo.outputPath('rgb.bmp');
  fs.writeFileSync(bmp, makeBmp(37, 23));
  files.push(bmp);

  // A fresh context per load: a reloaded page restores the previous file's state.
  const load = async (file: string, nativeFirstPaint: boolean) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await captureViewerMessages(page);
    if (nativeFirstPaint) await simulateNativeFirstPaint(page);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const result = await readouts(page, file);
    const adoptions = await page.evaluate(() => (window as any).__nativeAdoptions ?? 0);
    // Taken by a processor (one-shot) and, in gamma mode, the element on screen.
    const taken = await page.evaluate(() => (window as any).__tiffVisualizerBootstrap?.nativeImage === null);
    const shown = await page.evaluate(() => !!document.querySelector('img#native-fast-preview')?.isConnected);
    await context.close();
    return { result, adoptions, taken, shown, errors };
  };
  let shownCount = 0;
  for (const file of files) {
    const name = path.basename(file);
    const plain = await load(file, false);
    const native = await load(file, true);
    expect(native.adoptions, name).toBe(1);
    // A 24-bit BMP is read directly instead (faster than Chromium's decode).
    expect(native.taken, name).toBe(!name.endsWith('.bmp'));
    shownCount += native.shown ? 1 : 0;
    expect([...plain.errors, ...native.errors], name).toEqual([]);
    expect(native.result, name).toEqual(plain.result);
    // Pixel samples use the stored layout: grey with its tRNS alpha, and RGB for JPEG.
    if (name === 'gray-trns.png') expect(native.result.pixels[0].values).toEqual([3, 0]);
    if (name === 'photo.jpg') expect(native.result.pixels[0].values).toHaveLength(3);
  }
  expect(shownCount).toBeGreaterThan(0);
});

test('packed PNGs keep odd-width rows and original grayscale values', async ({ page }) => {
  const { encodePng } = require('../lib/png-fixture.js');
  const width = 37, height = 23;
  await captureViewerMessages(page);
  await page.goto('/');
  for (const depth of [1, 2, 4]) {
    const max = 2 ** depth - 1;
    const sample = (x: number, y: number) => (x + 3 * y) & max;
    const trns = depth === 2 ? Buffer.from([0, 1]) : undefined;
    const buffer = Buffer.from(encodePng({ width, height, ctype: 0, depth, interlace: true, sample, trns }));
    await page.locator('#web-file-input').setInputFiles({ name: `gray${depth}.png`, mimeType: 'image/png', buffer });
    await expect(page.locator('body')).toHaveClass(/ready/);
    await expect.poll(async () => (await request(page, 'inspect')).result?.typeMax).toBe(max);
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [35, 17], [36, 22]]) {
      const value = sample(x, y);
      const pixel = (await request(page, 'pixel', { x, y })).result;
      expect(pixel.values).toEqual(trns ? [value, value === 1 ? 0 : max] : [value]);
    }
    if (trns) {
      await request(page, 'display', { settings: { gamma: { in: 1, out: 2.2 } } });
      const alpha = await page.locator('body > canvas:not(.measure-overlay):visible').first().evaluate((canvas: HTMLCanvasElement) => {
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.drawImage(canvas, 0, 0);
        const rgba = ctx.getImageData(0, 0, 4, 1).data;
        return [rgba[3], rgba[7], rgba[11], rgba[15]];
      });
      expect(alpha).toEqual([255, 0, 255, 255]);
    }
  }
});

for (const [depth, bootstrap] of [[8, true], [8, false], [16, true]] as const) {
  test(`native ${depth}-bit PNG (bootstrap ${bootstrap}) keeps original samples after gamma adjustment`, async ({ page }) => {
    const { encodePng } = require('../lib/png-fixture.js');
    const width = 513, height = 257;
    const sample = (x: number, y: number) => ((x + 3 * y) & 255) * (depth === 16 ? 257 : 1);
    const buffer = Buffer.from(encodePng({ width, height, ctype: 0, depth, sample }));
    await captureViewerMessages(page);
    if (bootstrap) await simulateNativeFirstPaint(page);
    await page.addInitScript(({ width, height }) => {
      const read = CanvasRenderingContext2D.prototype.getImageData;
      (window as any).fullReads = 0;
      CanvasRenderingContext2D.prototype.getImageData = function (x, y, w, h, settings) {
        if (w === width && h === height) (window as any).fullReads++;
        return read.call(this, x, y, w, h, settings);
      };
    }, { width, height });
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'gray.png', mimeType: 'image/png', buffer });
    await expect(page.locator('body')).toHaveClass(/ready/);
    const displayed = page.locator('img.scale-to-fit:visible');
    await expect(displayed).toHaveCount(1);
    // Let the scheduled measurement refresh run with no ROIs selected.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const before = (await request(page, 'capture')).result.png;
    const reads = () => page.evaluate(() => (window as any).fullReads);
    expect(await reads()).toBe(0);
    const values = [sample(7, 12)];
    const pixel = async () => (await request(page, 'pixel', { x: 7, y: 12 })).result.values;
    expect(await pixel()).toEqual(values);
    expect(await reads()).toBe(depth === 8 ? 1 : 0);
    const display = await request(page, 'display', { settings: { gamma: { in: 1, out: 2.2 } } });
    expect(display.error).toBeUndefined();
    await expect(displayed).toHaveCount(0);
    expect((await request(page, 'capture')).result.png).not.toBe(before);
    expect(await pixel()).toEqual(values);
    expect(await reads()).toBe(depth === 8 ? 1 : 0);
  });
}

test('opening an opaque PNG after an auto-normalized array still defers pixel readback', async ({ page }) => {
  const { encodePng } = require('../lib/png-fixture.js');
  const width = 513, height = 257;
  const buffer = Buffer.from(encodePng({ width, height, ctype: 0, depth: 8,
    sample: (x: number, y: number) => (x + 3 * y) & 255 }));
  await captureViewerMessages(page);
  await page.goto('/');
  const input = page.locator('#web-file-input');
  await input.setInputFiles(path.resolve('test-samples/npy_f32_gray.npy'));
  await expect(page.locator('#web-status-size')).toHaveText('12x8');
  await input.setInputFiles({ name: 'gray.png', mimeType: 'image/png', buffer });
  await expect(page.locator('#web-status-size')).toHaveText('513x257');
  await expect(page.locator('img.scale-to-fit:visible')).toHaveCount(1);
  expect((await request(page, 'pixel', { x: 7, y: 12 })).result.values).toEqual([43]);
});

test('a first-paint PNG is not painted before it has loaded', async ({ page }) => {
  // Each progressive paint of a PNG that is still arriving decodes a
  // full-size bitmap beside the final one (two 256 MB decodes for an 8K
  // gray PNG16). The VS Code bootstrap keeps `loading` on the body until the
  // image's load event; only other formats may paint progressively.
  await page.goto('/');
  const visibility = await page.evaluate(() => {
    const body = document.createElement('div');
    body.className = 'container image loading';
    const images = ['png', 'jpg'].map(format => {
      const image = document.createElement('img');
      image.id = 'native-fast-preview';
      image.className = 'scale-to-fit';
      image.dataset.format = format;
      body.appendChild(image);
      return image;
    });
    document.body.appendChild(body);
    const read = () => images.map(image => getComputedStyle(image).visibility);
    const loading = read();
    body.classList.remove('loading');
    const loaded = read();
    body.remove();
    return { loading, loaded };
  });
  expect(visibility).toEqual({ loading: ['hidden', 'visible'], loaded: ['visible', 'visible'] });
});

test('settings change the picture behind a native first paint', async ({ browser }) => {
  const samples = path.resolve('test-samples');
  const files = {
    'photo.webp': fs.readFileSync(path.join(samples, 'webp_rgba8_partial_alpha.webp')),
    'photo.avif': fs.readFileSync(path.join(samples, 'avif_rgb8.avif')),
    'icon.ico': fs.readFileSync(path.join(samples, 'ico_rgba8_partial_alpha.ico')),
    'rgba.bmp': fs.readFileSync(path.join(samples, 'bmp_rgba32_partial_alpha.bmp')),
  };
  for (const [name, buffer] of Object.entries(files)) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await captureViewerMessages(page);
    await simulateNativeFirstPaint(page);
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name, mimeType: '', buffer });
    await expect(page.locator('body')).toHaveClass(/ready/);
    const native = page.locator('img#native-fast-preview');
    // Icons and bitmaps are decoded here, so their own canvas has replaced it.
    if (/\.(ico|bmp)$/.test(name)) await expect(native, name).toHaveCount(0);
    else await expect(native, name).toBeVisible();
    const before = (await request(page, 'capture')).result.png;
    const pixel = (await request(page, 'pixel', { x: 2, y: 1 })).result.values;
    expect((await request(page, 'display', { settings: { gamma: { in: 1, out: 2.2 } } })).error, name).toBeUndefined();
    await expect(native, name).toHaveCount(0);
    expect((await request(page, 'capture')).result.png, name).not.toBe(before);
    expect((await request(page, 'pixel', { x: 2, y: 1 })).result.values, name).toEqual(pixel);
    await context.close();
  }
});

// The browser converts the colours of these files to sRGB for the first paint,
// while the readout has the stored samples. A brightness change must not
// replace that picture with the unconverted samples.
for (const [name, chunks] of [['PQ', [['cICP', [9, 16, 0, 1]]]], ['linear', [['gAMA', [0, 1, 0x86, 0xa0]]]]] as const) for (const depth of [8, 16]) for (const bootstrap of name === 'PQ' ? [true, false] : [true]) {
  test(`a tiny brightness change keeps the colours of a ${depth}-bit ${name} PNG${bootstrap ? '' : ' on the website'}`, async ({ page }) => {
    const top = 2 ** depth - 1;
    const sample = (x: number, y: number, c: number) => Math.round(top * (0.2 + (x + y * 3 + c * 9) / 100));
    const png = withChunks(Buffer.from(encodePng({ width: 24, height: 10, ctype: 2, depth, sample })), chunks);
    await captureViewerMessages(page);
    if (bootstrap) await simulateNativeFirstPaint(page);
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'hdr.png', mimeType: 'image/png', buffer: png });
    await expect(page.locator('body')).toHaveClass(/ready/);
    const native = page.locator('img#native-fast-preview');
    if (bootstrap) await expect(native).toBeVisible();
    const shown = async () => {
      const { png: encoded } = (await request(page, 'capture')).result;
      return page.evaluate(async source => {
        const image = new Image();
        image.src = source.startsWith('data:') ? source : `data:image/png;base64,${source}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        return [...context.getImageData(0, 0, image.width, image.height).data];
      }, encoded);
    };
    const before = await shown();
    // What the browser makes of the file, not its codes drawn as they are.
    const browser = await page.evaluate(async bytes => {
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return [...context.getImageData(0, 0, image.width, image.height).data];
    }, [...png]);
    expect(Math.max(...before.map((value, i) => Math.abs(value - browser[i])))).toBeLessThanOrEqual(3);
    const stored = [0, 1, 2].map(c => sample(5, 4, c));
    expect((await request(page, 'pixel', { x: 5, y: 4 })).result.values).toEqual(stored);
    expect((await request(page, 'display', { settings: { brightness: { offset: 0.01 } } })).error).toBeUndefined();
    await expect(native).toHaveCount(0);
    const after = await shown();
    expect(after).toHaveLength(before.length);
    expect(after).not.toEqual(before);
    expect(Math.max(...after.map((value, i) => Math.abs(value - before[i])))).toBeLessThanOrEqual(3);
    expect((await request(page, 'pixel', { x: 5, y: 4 })).result.values).toEqual(stored);
  });
}
