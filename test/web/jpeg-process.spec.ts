import * as fs from 'node:fs';
import * as path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

/**
 * Browsers decode only 8-bit baseline and progressive JPEG. Given a lossless
 * codestream Chromium still reported the size and then drew nothing, so these
 * files opened as an empty canvas with no error.
 */

const canvas = 'body > canvas:not(.measure-overlay)';

test('a 12-bit lossless JPEG decodes in Rust with its own range', async ({ page }) => {
  await page.goto('/');
  // 64x48, value (x * 64 + y) % 4096, written by pure_jpegli at precision 12.
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/lossless-12bit.jpg'));
  await expect(page.locator(canvas)).toBeVisible();
  await expect.poll(() => page.locator(canvas).evaluate((e: HTMLCanvasElement) => e.width)).toBe(64);
  const centre = await page.locator(canvas).evaluate((element: HTMLCanvasElement) => {
    const copy = document.createElement('canvas');
    copy.width = element.width;
    copy.height = element.height;
    const context = copy.getContext('2d')!;
    context.drawImage(element, 0, 0);
    return Array.from(context.getImageData(32, 24, 1, 1).data);
  });
  // 2072 of 4095, not of 65535: the 12-bit range is kept.
  expect(centre[0]).toBeGreaterThanOrEqual(128);
  expect(centre[0]).toBeLessThanOrEqual(130);
});

test('a 12-bit lossy JPEG decodes in Rust with its own range', async ({ page, context }) => {
  // Sequential 12-bit (SOF1), written by libjpeg-turbo; 1753 at the centre.
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/extended-12bit.jpg'));
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => page.locator(canvas).evaluate((e: HTMLCanvasElement) => e.width)).toBe(64);
  const centre = await page.locator(canvas).evaluate((element: HTMLCanvasElement) => {
    const copy = document.createElement('canvas');
    copy.width = element.width;
    copy.height = element.height;
    const context = copy.getContext('2d')!;
    context.drawImage(element, 0, 0);
    return Array.from(context.getImageData(32, 24, 1, 1).data);
  });
  // 1753 of 4095.
  expect(centre[0]).toBeGreaterThanOrEqual(108);
  expect(centre[0]).toBeLessThanOrEqual(110);
  await page.evaluate(() => {
    (window as any).acquireVsCodeApi().postMessage({ type: 'executeCommand', command: 'tiffVisualizer.copyImageInfo' });
  });
  await expect(page.locator('#web-toast-region')).toContainText('Image information copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('Format: jpg');
  expect(copied).toContain('Bits per sample: 12');
});

test('a lossless JPEG keeps the JPEG settings and names its compression', async ({ page, context }) => {
  // It was reported as PNG with Deflate compression, so it read and changed
  // the PNG display settings instead of the JPEG ones.
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/lossless-12bit.jpg'));
  await expect(page.locator('body')).toHaveClass(/ready/);
  await page.evaluate(() => {
    (window as any).acquireVsCodeApi().postMessage({ type: 'executeCommand', command: 'tiffVisualizer.copyImageInfo' });
  });
  await expect(page.locator('#web-toast-region')).toContainText('Image information copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('Format: jpg');
  expect(copied).toContain('Bits per sample: 12');
});

test('a hierarchical JPEG names what the viewer cannot decode', async ({ page }) => {
  await page.goto('/');
  const header = Buffer.from([
    0xff, 0xd8, 0xff, 0xc5, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9,
  ]);
  await page.locator('#web-file-input').setInputFiles({ name: 'hierarchical.jpg', mimeType: 'image/jpeg', buffer: header });
  await expect(page.locator('.image-load-error p')).toContainText('hierarchical coding');
});

/** Opens a file and collects what the viewer tells the host about it. */
async function openWithMessages(page: Page, file: string) {
  await captureViewerMessages(page);
  await page.addInitScript(() => {
    (window as any).__messages = [];
    window.addEventListener('__testViewerMessage', event => (window as any).__messages.push((event as CustomEvent).detail));
  });
  await openInViewer(page, file);
  return page.evaluate(() => ((window as any).__messages as any[]).map(({ type, value, message }) => ({ type, value, message })));
}

test('a near-lossless JPEG-LS file states its precision and largest error', async ({ page }) => {
  // Written by CharLS with NEAR 2 from (x * 64 + y * 3) % 4096.
  const messages = await openWithMessages(page, 'test-samples/jpegfamily/near2-12bit.jls');
  expect(messages.filter(m => m.type === 'formatInfo').at(-1)!.value).toMatchObject({
    width: 64, height: 48, bitsPerSample: 12, samplesPerPixel: 1, formatType: 'jpg',
    compression: 'JPEG-LS, near-lossless with a maximum error of 2',
  });
  const { values } = await automation(page, 'pixel', { x: 32, y: 24 });
  expect(Math.abs(values[0] - (32 * 64 + 24 * 3))).toBeLessThanOrEqual(2);
});

test('colour JPEG-LS and lossless JPEG open with their stored bytes', async ({ page }) => {
  for (const file of ['rgb8.jls', 'lossless-rgb8.jpg']) {
    const messages = await openWithMessages(page, `test-samples/jpegfamily/${file}`);
    expect(messages.filter(m => m.type === 'formatInfo').at(-1)!.value, file).toMatchObject({ bitsPerSample: 8, samplesPerPixel: 3 });
    expect((await automation(page, 'pixel', { x: 10, y: 20 })).values, file).toEqual([40, 100, 60]);
    expect((await automation(page, 'inspect')).typeMax, file).toBe(255);
  }
});

test('a fourth component is a sample, not opacity', async ({ page }) => {
  // It was drawn as alpha, so K = 30 made the picture nearly transparent.
  await openWithMessages(page, 'test-samples/jpegfamily/lossless-4ch8.jpg');
  expect((await automation(page, 'pixel', { x: 10, y: 20 })).values).toEqual([40, 100, 60, 30]);
  const alpha = await page.locator(canvas).evaluate((element: HTMLCanvasElement) => {
    const copy = document.createElement('canvas');
    copy.width = element.width;
    copy.height = element.height;
    const context = copy.getContext('2d')!;
    context.drawImage(element, 0, 0);
    return Array.from(context.getImageData(10, 20, 1, 1).data);
  });
  expect(alpha).toEqual([40, 100, 60, 255]);
});

test('a lossless JPEG cut short shows what it holds and says so', async ({ page }) => {
  const whole = fs.readFileSync('test-samples/lossless-12bit.jpg');
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({
    name: 'cut.jpg', mimeType: 'image/jpeg', buffer: whole.subarray(0, Math.floor(whole.length * 0.6)),
  });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect(page.locator('#web-toast-region')).toContainText('cut short or damaged');
  // The start of the file is still exact: (x * 64 + y) % 4096.
  expect((await automation(page, 'pixel', { x: 5, y: 3 })).values).toEqual([323]);
});

test('lossless JPEG decodes in the worker', async ({ page }) => {
  const timings: string[] = [];
  page.on('console', message => timings.push(message.text()));
  await openWithMessages(page, 'test-samples/lossless-12bit.jpg');
  await expect.poll(() => timings.join('\n')).toContain('jpeg-lossless (worker)');
});

test('a photo cut short says how much of it is missing', async ({ page }) => {
  const whole = fs.readFileSync('test-samples/jpegfamily/baseline-420.jpg');
  await page.goto('/');
  const open = (name: string, buffer: Buffer) => page.locator('#web-file-input').setInputFiles({ name, mimeType: 'image/jpeg', buffer });
  await open('cut.jpg', whole.subarray(0, whole.length >> 1));
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect(page.locator('#web-toast-region')).toContainText('of 200 rows are incomplete');
});

/** An APP1 segment whose Exif directory holds only an orientation. */
function exifSegment(orientation: number): Buffer {
  const tiff = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  return Buffer.concat([Buffer.from([0xff, 0xe1, 0, body.length + 2]), body]);
}

test('a lossless JPEG is turned by its Exif orientation, past padding and large metadata', async ({ page }) => {
  const file = fs.readFileSync('test-samples/lossless-12bit.jpg');
  const large = Buffer.concat([Buffer.from([0xff, 0xe2, 0xff, 0xff]), Buffer.alloc(0xfffd, 1)]);
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'turned.jpg', mimeType: 'image/jpeg', buffer: Buffer.concat([
    file.subarray(0, 2), Buffer.from([0xff]), exifSegment(6), large, large, large, file.subarray(2),
  ]) });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/);
  const { width, height } = await automation(page, 'inspect');
  expect([width, height]).toEqual([48, 64]);
  // Stored pixel (x, y) = (3, 45) holds 3 * 64 + 45; a quarter turn clockwise shows it at (47 - 45, 3).
  expect((await automation(page, 'pixel', { x: 2, y: 3 })).values).toEqual([3 * 64 + 45]);
});

test('arithmetic-coded and 12-bit progressive JPEGs open', async ({ page }) => {
  await captureViewerMessages(page);
  for (const [file, typeMax] of [['arithmetic-progressive', 255], ['progressive-12bit-420', 4095]] as const) {
    const { inspect } = await openInViewer(page, `test-samples/jpegfamily/${file}.jpg`);
    expect([inspect.width, inspect.height, inspect.typeMax]).toEqual([140, 57, typeMax]);
  }
  await openInViewer(page, 'test-samples/jpegfamily/arithmetic-progressive.jpg');
  // djpeg's sample.
  expect((await automation(page, 'pixel', { x: 30, y: 20 })).values).toEqual([25, 141, 58]);
});
