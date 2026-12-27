import { expect, test, type Page } from '@playwright/test';

import { automation, captureViewerMessages } from './viewer-automation';

/**
 * A large JPEG is shown as the browser's <img>; its samples were read back on
 * the main thread at the first range change, a 150-300 ms freeze for a
 * 12-30 MP photo. A worker now reads them when they are first used. The
 * samples must be the <img> readback's, EXIF orientation included, and a
 * file with multi-picture (gain-map) data must keep the main-thread readback,
 * because Chromium applies a gain map only to the <img>.
 */

const WIDTH = 640;
const HEIGHT = 480;
/** Inside both the oriented 480x640 and the plain 640x480 image. */
const POINTS = [[0, 0], [479, 0], [0, 479], [479, 479], [123, 456], [300, 17]];

/** APP1 Exif with orientation 6 (rotate 90° clockwise), big-endian TIFF. */
const EXIF_ORIENTATION_6 = [
  0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
  0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
  0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00,
];
/** An APP2 multi-picture segment header, as gain-map photos carry. */
const MPF_SEGMENT = [0xff, 0xe2, 0x00, 0x0c, 0x4d, 0x50, 0x46, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00];

/** Spy on main-thread readbacks and on worker results turned into ImageData. */
async function spyOnReadbacks(page: Page) {
  await page.addInitScript(() => {
    const spy = { mainReadbacks: [] as number[], workerImages: [] as number[] };
    (window as any).__readbackSpy = spy;
    const getImageData = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (this: CanvasRenderingContext2D, ...args: any[]) {
      spy.mainReadbacks.push(args[2] * args[3]);
      return (getImageData as any).apply(this, args);
    } as typeof getImageData;
    window.ImageData = new Proxy(ImageData, {
      construct(target, args) {
        if (args[0] instanceof Uint8ClampedArray) spy.workerImages.push(args[1] * args[2]);
        return Reflect.construct(target, args);
      },
    });
  });
}

/** A noisy 640x480 JPEG with the given segments after SOI, and the <img> readback at POINTS. */
function makeJpeg(page: Page, segments: number[]) {
  return page.evaluate(async ({ width, height, segments, points }) => {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d')!;
    const image = context.createImageData(width, height);
    let seed = 7;
    for (let i = 0; i < width * height; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      const x = i % width, y = Math.floor(i / width);
      image.data.set([(x * 255 / width + (seed & 31)) & 255, (y * 255 / height + (seed >> 8 & 31)) & 255, (x + y + (seed >> 16 & 63)) & 255, 255], i * 4);
    }
    context.putImageData(image, 0, 0);
    const encoded = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
    const bytes = new Uint8Array(encoded.length + segments.length);
    bytes.set(encoded.subarray(0, 2));
    bytes.set(segments, 2);
    bytes.set(encoded.subarray(2), 2 + segments.length);
    const element = new Image();
    element.src = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    await element.decode();
    const reader = document.createElement('canvas');
    reader.width = element.naturalWidth;
    reader.height = element.naturalHeight;
    const readerContext = reader.getContext('2d', { willReadFrequently: true })!;
    readerContext.drawImage(element, 0, 0);
    const pixels = readerContext.getImageData(0, 0, reader.width, reader.height).data;
    const spy = (window as any).__readbackSpy;
    spy.mainReadbacks.length = 0;
    spy.workerImages.length = 0;
    return {
      bytes: Array.from(bytes),
      size: [reader.width, reader.height],
      expected: points.map(([x, y]) => Array.from(pixels.subarray((y * reader.width + x) * 4, (y * reader.width + x) * 4 + 3))),
    };
  }, { width: WIDTH, height: HEIGHT, segments, points: POINTS });
}

async function open(page: Page, name: string, bytes: number[]) {
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'image/jpeg', buffer: Buffer.from(bytes) });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}

const spyState = (page: Page) => page.evaluate(() => {
  const spy = (window as any).__readbackSpy;
  return { mainReadbacks: [...spy.mainReadbacks], workerImages: [...spy.workerImages] };
});

test('a large JPEG is read back in a worker with the <img> samples and orientation', async ({ page }) => {
  await spyOnReadbacks(page);
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const jpeg = await makeJpeg(page, EXIF_ORIENTATION_6);
  expect(jpeg.size).toEqual([HEIGHT, WIDTH]);
  await open(page, 'oriented.jpg', jpeg.bytes);
  // Only shown: past the idle callback (1 s timeout) nothing has read its samples.
  await page.waitForTimeout(1500);
  expect((await spyState(page)).workerImages.filter(pixels => pixels === WIDTH * HEIGHT)).toEqual([]);

  await automation(page, 'display', { settings: { normalization: { min: 0, max: 128, autoNormalize: false, gammaMode: false } } });
  for (const [index, [x, y]] of POINTS.entries()) {
    expect((await automation(page, 'pixel', { x, y })).values, `pixel ${x},${y}`).toEqual(jpeg.expected[index]);
  }
  const { mainReadbacks, workerImages } = await spyState(page);
  expect(workerImages).toContain(WIDTH * HEIGHT);
  expect(mainReadbacks.filter(pixels => pixels >= WIDTH * HEIGHT)).toEqual([]);
});

test('the first measurement of a large JPEG waits for its samples off the main thread', async ({ page }) => {
  await spyOnReadbacks(page);
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const jpeg = await makeJpeg(page, []);
  await open(page, 'measured.jpg', jpeg.bytes);
  await page.waitForTimeout(1500);
  const { rows } = await automation(page, 'region', { x: 123, y: 456, width: 1, height: 1 });
  expect(rows[0].mean).toBe(jpeg.expected[4][0]);
  const { mainReadbacks } = await spyState(page);
  expect(mainReadbacks.filter(pixels => pixels >= WIDTH * HEIGHT)).toEqual([]);
});

test('a JPEG with multi-picture data keeps the main-thread readback', async ({ page }) => {
  await spyOnReadbacks(page);
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const jpeg = await makeJpeg(page, MPF_SEGMENT);
  await open(page, 'multi-picture.jpg', jpeg.bytes);
  // Past the idle callback (1 s timeout) that would start a worker readback.
  await page.waitForTimeout(1500);
  expect((await spyState(page)).workerImages.filter(pixels => pixels === WIDTH * HEIGHT)).toEqual([]);
  await automation(page, 'display', { settings: { normalization: { min: 0, max: 128, autoNormalize: false, gammaMode: false } } });
  for (const [index, [x, y]] of POINTS.entries()) {
    expect((await automation(page, 'pixel', { x, y })).values, `pixel ${x},${y}`).toEqual(jpeg.expected[index]);
  }
  expect((await spyState(page)).mainReadbacks.filter(pixels => pixels === WIDTH * HEIGHT)).toHaveLength(1);
});
