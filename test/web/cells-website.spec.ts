import { test, expect } from '@playwright/test';
import { scalarTiff } from './scalar-tiff';

// The Cells panel asks its host for files. The website answers "Browse…" with
// the browser's picker, and says that typed paths need the picker instead.
test('the website hands a picked cell mask to the Cells panel', async ({ page }) => {
  await page.goto('/');
  // An 8×4 image and a label mask of the same size with two cells.
  const image = [...scalarTiff(Array.from({ length: 32 }, (_, i) => i), 8, 16, 1, false)];
  const mask = [...scalarTiff(Array.from({ length: 32 }, (_, i) => (i % 8 < 4 ? 1 : 2)), 8, 16, 1, false)];
  await page.locator('#web-file-input').setInputFiles({ name: 'image.tif', mimeType: 'image/tiff', buffer: Buffer.from(image) });
  await expect(page.locator('body')).toHaveClass(/ready/);
  await page.evaluate(() => (window as any).acquireVsCodeApi().postMessage({ type: 'executeCommand', command: 'tiffVisualizer.toggleCells' }));
  const section = page.locator('.cells-section, [class*="cells"]').filter({ has: page.getByRole('button', { name: 'Browse…' }) }).first();
  await expect(section).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await section.getByRole('button', { name: 'Browse…' }).click();
  await (await chooser).setFiles({ name: 'cells_mask.tif', mimeType: 'image/tiff', buffer: Buffer.from(mask) });
  await expect(page.locator('.cell-set .channel-name').first()).toContainText('cells_mask', { timeout: 15_000 });
  await expect(page.locator('body')).not.toContainText('not available in this page');
  await expect(page.locator('#web-toast-region')).not.toContainText('requires the VS Code extension');

  // A typed path cannot be resolved by a web page; the panel says why.
  await page.getByRole('textbox', { name: 'Path of a cell boundaries .parquet file or a label mask image' }).fill('other_mask.tif');
  await page.getByRole('textbox', { name: 'Path of a cell boundaries .parquet file or a label mask image' }).press('Enter');
  await expect(section).toContainText('choose the cell file with Browse');
});
