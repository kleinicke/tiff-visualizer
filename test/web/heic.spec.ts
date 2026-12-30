import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { encodePng } = require('../lib/png-fixture.js');

/**
 * HEIC photos are decoded by the computer, not by the viewer, and most test
 * machines have no HEVC decoder. So these specs replace the browser's
 * `VideoDecoder` with one that paints each tile of the known fixture picture:
 * that checks everything the viewer does itself (container, tile order, crop,
 * turn, mirror, alpha). The last spec uses the real decoder where one exists.
 * Expected sizes and corners come from libheif (scripts/make-heic-testdata.py).
 */
const RED = [230, 30, 30], GREEN = [30, 200, 40], BLUE = [30, 60, 230], YELLOW = [240, 220, 40];
const cases = [
  // file, size, top-left, top-right, bottom-left, bottom-right
  ['heic_single.heic', [300, 200], RED, GREEN, BLUE, YELLOW],
  ['heic_grid.heic', [300, 200], RED, GREEN, BLUE, YELLOW],
  ['heic_grid_rotated.heic', [200, 300], GREEN, YELLOW, RED, BLUE],
  ['heic_grid_rotated_mirrored.heic', [200, 300], YELLOW, GREEN, BLUE, RED],
] as const;

async function fakeDecoder(page: Page, supported: boolean) {
  await page.addInitScript(supported => {
    const picture = new OffscreenCanvas(384, 256);
    const ctx = picture.getContext('2d')!;
    ctx.fillStyle = 'rgb(128,128,128)'; ctx.fillRect(0, 0, 384, 256);
    for (const [color, x, y] of [['230,30,30', 0, 0], ['30,200,40', 204, 0], ['30,60,230', 0, 136], ['240,220,40', 204, 136]] as const) {
      ctx.fillStyle = `rgb(${color})`; ctx.fillRect(x, y, 96, 64);
    }
    (window as any).VideoDecoder = class {
      static async isConfigSupported(config: VideoDecoderConfig) { return { supported, config }; }
      state = 'unconfigured';
      config!: VideoDecoderConfig;
      constructor(readonly init: VideoDecoderInit) {}
      configure(config: VideoDecoderConfig) { this.config = config; this.state = 'configured'; }
      decode(chunk: EncodedVideoChunk) {
        const { codedWidth: w, codedHeight: h, codec } = this.config;
        const tile = new OffscreenCanvas(w!, h!);
        const tileCtx = tile.getContext('2d')!;
        if (codec.startsWith('hvc1.4.')) { // The alpha picture is 4:0:0.
          tileCtx.fillStyle = 'rgb(90,90,90)'; tileCtx.fillRect(0, 0, w!, h!);
        } else {
          tileCtx.drawImage(picture, -(chunk.timestamp % 3) * w!, -Math.floor(chunk.timestamp / 3) * h!);
        }
        this.init.output(new VideoFrame(tile, { timestamp: chunk.timestamp }));
      }
      async flush() {}
      close() { this.state = 'closed'; }
    };
  }, supported);
}

async function corners(page: Page, width: number, height: number) {
  const values = [];
  for (const [x, y] of [[4, 4], [width - 5, 4], [4, height - 5], [width - 5, height - 5]]) {
    values.push((await automation(page, 'pixel', { x, y })).values);
  }
  return values;
}

for (const [file, size, ...expected] of cases) {
  test(`${file} is put together from its tiles the way the file says`, async ({ page }) => {
    const problems = collectProblems(page);
    await fakeDecoder(page, true);
    await captureViewerMessages(page);
    const { inspect } = await openInViewer(page, `test-samples/${file}`);
    expect([inspect.width, inspect.height]).toEqual(size);
    expect(await corners(page, size[0], size[1])).toEqual(expected);
    expect(problems).toEqual([]);
  });
}

test('a cropped HEIC keeps only the part its crop box names', async ({ page }) => {
  await fakeDecoder(page, true);
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, 'test-samples/heic_grid_cropped.heic');
  expect([inspect.width, inspect.height]).toEqual([200, 100]);
  expect((await automation(page, 'pixel', { x: 4, y: 95 })).values).toEqual(BLUE);
  expect((await automation(page, 'pixel', { x: 4, y: 4 })).values).toEqual([128, 128, 128]);
});

test('HEIC transparency is read without rounding the colour', async ({ page }) => {
  await fakeDecoder(page, true);
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/heic_alpha.heic');
  expect((await automation(page, 'pixel', { x: 4, y: 4 })).values).toEqual([...RED, 90]);
});

test('without an HEVC decoder the error says so and what to do', async ({ page }) => {
  await fakeDecoder(page, false);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles('test-samples/heic_grid.heic');
  const message = page.locator('.image-load-error p');
  await expect(message).toContainText('no usable HEVC decoder was found');
  await expect(message).toContainText('Converting the photo to JPEG or PNG always works.');
});

test.describe('inside VS Code', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Code/1.151.0 Chrome/150.0.0.0 Electron/43.8.13 Safari/537.36' });
  test('the error points to the website instead of a Windows extension VS Code cannot use', async ({ page }) => {
    await fakeDecoder(page, false);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('#web-file-input').setInputFiles('test-samples/heic_grid.heic');
    const message = page.locator('.image-load-error p');
    await expect(message).toContainText('images.f-kleinicke.de');
    await expect(message).not.toContainText('Microsoft Store');
  });
});

async function systemConverter(page: Page, png: string | null) {
  await page.addInitScript(png => {
    // Stands in for the VS Code host on a Mac: it offers the converter and answers with PNG bytes.
    new MutationObserver((_records, observer) => {
      const meta = document.getElementById('image-preview-settings');
      if (!meta) return;
      meta.dataset.settings = JSON.stringify({ ...JSON.parse(meta.dataset.settings!), systemImageDecoder: true });
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
    window.addEventListener('__testViewerMessage', event => {
      const message = (event as CustomEvent).detail;
      if (message.type !== 'systemDecodeRequest') return;
      const heic = String.fromCharCode(...message.bytes.subarray(4, 12)) === 'ftypheic';
      window.postMessage({ type: 'systemDecodeResult', id: message.id,
        ...(heic && png ? { bytes: Uint8Array.from(atob(png), c => c.charCodeAt(0)) } : { error: 'conversion failed' }) }, location.origin);
    });
  }, png);
}

test('a host with a system converter is asked when the browser cannot decode', async ({ page }) => {
  await fakeDecoder(page, false);
  await systemConverter(page, readFileSync('test-samples/heic_reference.png').toString('base64'));
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, 'test-samples/heic_grid.heic');
  expect([inspect.width, inspect.height]).toEqual([300, 200]);
  expect(await corners(page, 300, 200)).toEqual([RED, GREEN, BLUE, YELLOW]);
});

test('transparent HEIC uses the image converter even when video decoding is available', async ({ page }) => {
  // A monochrome video decoder may clamp the upper opacity levels.
  // Three neighbouring values in the converter output must stay distinct.
  const png = Buffer.from(encodePng({
    width: 300, height: 200, depth: 8, ctype: 6,
    sample: (x: number, _y: number, c: number) => c === 3 ? 250 + (x % 3) : RED[c],
  })).toString('base64');
  await fakeDecoder(page, true);
  await systemConverter(page, png);
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, 'test-samples/heic_alpha.heic');
  expect(inspect.decodedWith).toBe('system image converter');
  for (const x of [0, 1, 2]) {
    expect((await automation(page, 'pixel', { x, y: 1 })).values[3]).toBe(250 + x);
  }
});

test('a failed image converter still lets the browser open a transparent HEIC', async ({ page }) => {
  await fakeDecoder(page, true);
  await systemConverter(page, null);
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, 'test-samples/heic_alpha.heic');
  expect(inspect.decodedWith).toBe('browser HEVC decoder');
  expect((await automation(page, 'pixel', { x: 4, y: 4 })).values).toEqual([...RED, 90]);
});

test('the real decoder shows the same picture, where the computer has one', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const supported = await page.evaluate(async () => typeof VideoDecoder === 'function'
    && (await VideoDecoder.isConfigSupported({ codec: 'hvc1.3.E.L30.90', codedWidth: 128, codedHeight: 128 })).supported);
  test.skip(!supported, 'This computer has no HEVC decoder the browser can use.');
  for (const [file, size, ...expected] of cases) {
    await openInViewer(page, `test-samples/${file}`);
    const actual = await corners(page, size[0], size[1]);
    for (const [corner, values] of expected.entries()) {
      for (const [channel, value] of values.entries()) {
        expect(Math.abs(actual[corner][channel] - value), `${file} corner ${corner}: ${actual[corner]} for ${values}`).toBeLessThanOrEqual(4);
      }
    }
  }
});

test('a decoder that drops Display P3 primaries still shows the intended colours', async ({ page }) => {
  // The fake decoder draws the raw channels into an untagged sRGB frame.
  // Change only the container primaries. Display P3 (230, 30, 30) maps to
  // (251, 0, 0) in sRGB after clipping.
  const buffer = readFileSync('test-samples/heic_single.heic');
  const at = buffer.indexOf('nclx');
  expect(at).toBeGreaterThan(0);
  buffer.writeUInt16BE(12, at + 4);
  await fakeDecoder(page, true);
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({ name: 'p3.heic', mimeType: 'image/heic', buffer });
  await expect(page.locator('body')).toHaveClass(/\bready\b/);
  const { values } = await automation(page, 'pixel', { x: 4, y: 4 });
  expect(Math.abs(values[0] - 251)).toBeLessThanOrEqual(2);
  expect(values.slice(1)).toEqual([0, 0]);
});
