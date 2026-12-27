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
