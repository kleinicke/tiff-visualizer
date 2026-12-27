import { test, expect } from '@playwright/test';
import path from 'node:path';

/**
 * "Scan Barcodes" on the website: the Tapirscan worker and its wasm must ship
 * with the standalone build, and a QR code in the shown image comes back as a
 * card with its type and text. Turning scanning off removes the cards.
 */
const run = (page: import('@playwright/test').Page, command: string) => page.evaluate(name => {
  (window as any).acquireVsCodeApi().postMessage({ type: 'executeCommand', command: name });
}, command);

test('a QR code in the shown image is read and listed', async ({ page }) => {
  const failed: string[] = [];
  page.on('requestfailed', request => { if (/tapirscan|barcode/i.test(request.url())) failed.push(request.url()); });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/e2e/qr-code.png'));
  await expect(page.locator('body')).toHaveClass(/ready/);

  await run(page, 'tiffVisualizer.toggleBarcodeScanning');
  const card = page.locator('.barcode-card');
  await expect(card).toHaveCount(1, { timeout: 20_000 });
  await expect(card.locator('.barcode-text')).toHaveText('tiff-visualizer barcode test 123');
  await expect(card.locator('.barcode-title')).toContainText(/QR/i);
  expect(failed).toEqual([]);

  await run(page, 'tiffVisualizer.toggleBarcodeScanning');
  await expect(card).toHaveCount(0);
});

/** Formats of tickets, ID cards and libraries, which Tapirscan's default selection leaves out. */
for (const [format, title, text] of [
  ['PDF417', 'PDF417', 'ID card 4711'],
  ['Aztec', 'Aztec', 'Train ticket 0815'],
  ['Code93', 'Code 93', 'LAB-93'],
  ['MicroQRCode', 'Micro QR Code', '12345'],
] as const) {
  test(`a ${title} code is read`, async ({ page }) => {
    const { createWriter } = await import('tapirscan/write');
    const writer = await createWriter();
    const buffer = Buffer.from(writer.png(writer.image(format, text, { moduleSize: 4 })));
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: `${format}.png`, mimeType: 'image/png', buffer });
    await expect(page.locator('body')).toHaveClass(/ready/);
    await run(page, 'tiffVisualizer.toggleBarcodeScanning');
    const card = page.locator('.barcode-card');
    await expect(card).toHaveCount(1, { timeout: 20_000 });
    await expect(card.locator('.barcode-text')).toHaveText(text);
    await expect(card.locator('.barcode-title span')).toHaveText(title);
  });
}

/** The browser shows such a JPEG itself, and the canvas behind it stays empty. */
test('a code in a JPEG photo is read', async ({ page }) => {
  const { createWriter } = await import('tapirscan/write');
  const writer = await createWriter();
  const { width, height, data } = writer.image('EAN13', '4104420031326', { moduleSize: 8, channels: 4 });
  await page.goto('/');
  const jpeg = await page.evaluate(async ({ width, height, rgba }) => {
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    return [...new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer())];
  }, { width, height, rgba: [...data] });
  await page.locator('#web-file-input').setInputFiles({ name: 'label.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg) });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await run(page, 'tiffVisualizer.toggleBarcodeScanning');
  await expect(page.locator('.barcode-text')).toHaveText('4104420031326', { timeout: 20_000 });
});
