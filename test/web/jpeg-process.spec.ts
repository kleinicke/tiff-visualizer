import * as path from 'node:path';

import { expect, test } from '@playwright/test';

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

test('an arithmetic-coded JPEG names what the browser cannot decode', async ({ page }) => {
  await page.goto('/');
  const header = Buffer.from([
    0xff, 0xd8, 0xff, 0xc9, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9,
  ]);
  await page.locator('#web-file-input').setInputFiles({ name: 'arith.jpg', mimeType: 'image/jpeg', buffer: header });
  await expect(page.locator('.image-load-error p')).toContainText('arithmetic coding');
});
