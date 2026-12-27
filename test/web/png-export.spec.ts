import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * "Export image" on the website downloads the rendered view as PNG. With default
 * settings an 8-bit image must come back pixel for pixel, and decoded formats
 * (float TIFF, 16-bit PNG, EXR) must export at their own size, not the canvas's.
 */
const run = (page: Page, command: string) => page.evaluate(name => {
  (window as any).acquireVsCodeApi().postMessage({ type: 'executeCommand', command: name });
}, command);

async function exportPng(page: Page, file: string) {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path.resolve(file));
  await expect(page.locator('body')).toHaveClass(/ready/);
  const download = page.waitForEvent('download');
  await run(page, 'tiffVisualizer.exportLayers');
  // Single-channel images also offer a PNG with the color bar: the popover
  // then starts on the plain PNG, since no bar is shown.
  const popover = page.locator('#web-control-popover');
  const asked = await Promise.race([download.then(() => false), popover.waitFor({ state: 'visible' }).then(() => true)]);
  if (asked) await popover.getByRole('button', { name: 'Export' }).click();
  const saved = await download;
  return { name: saved.suggestedFilename(), bytes: fs.readFileSync(await saved.path()) };
}

/** RGBA of a PNG or JPEG as the browser decodes it, without colour conversion. */
function decode(page: Page, bytes: Buffer, type: string) {
  return page.evaluate(async ([base64, mime]) => {
    const raw = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([raw], { type: mime }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return { width: bitmap.width, height: bitmap.height, data: Array.from(context.getImageData(0, 0, bitmap.width, bitmap.height).data) };
  }, [bytes.toString('base64'), type]);
}

for (const [file, type] of [['test-samples/png_u8_rgb.png', 'image/png'], ['test-samples/e2e/pattern.jpg', 'image/jpeg']]) {
  test(`exporting ${path.basename(file)} with default settings returns its pixels`, async ({ page }) => {
    const exported = await exportPng(page, file);
    expect(exported.name).toBe(`${path.basename(file).replace(/\.[^.]+$/, '')}-export.png`);
    const got = await decode(page, exported.bytes, 'image/png');
    const want = await decode(page, fs.readFileSync(path.resolve(file)), type);
    expect([got.width, got.height]).toEqual([want.width, want.height]);
    expect(got.data).toEqual(want.data);
  });
}

for (const [file, width, height] of [
  ['test-samples/zstd_ref_f32.tif', 160, 120],
  ['test-samples/png_u16_gray.png', 16, 10],
  ['test-samples/exr_zip_rgba_half_id.exr', 151, 300],
] as const) {
  test(`exporting ${path.basename(file)} keeps the image size and contrast`, async ({ page }) => {
    const got = await decode(page, (await exportPng(page, file)).bytes, 'image/png');
    expect([got.width, got.height]).toEqual([width, height]);
    const red = got.data.filter((_, i) => i % 4 === 0);
    expect(Math.min(...red)).toBe(0);
    expect(Math.max(...red)).toBe(255);
  });
}
