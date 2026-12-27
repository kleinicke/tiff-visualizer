import * as path from 'node:path';

import { expect, test } from '@playwright/test';

/**
 * A PSD's layer rasters are canvas-sized RGBA each (300 MB for three layers
 * of a 5000² document), so they decode only when the Layers view opens. The
 * overlay still offers them, counted from the document structure.
 */
test('a PSD decodes its layers only when Layers opens', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const requests: string[] = [];
    (window as any).layerDecodeRequests = requests;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (message?.options?.layersOnly) { requests.push(String(message.format)); }
      return (post as any).call(this, message, ...rest);
    };
  });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/e2e/pattern.psd'));
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  const overlay = page.locator('.layered-preview-overlay');
  await expect(overlay.locator('.layered-preview-fidelity')).toHaveText('2 raster layers');
  const open = overlay.getByRole('button', { name: 'Open Layers' });
  await expect(open).toBeVisible();
  // Give a background decode the time it used to take; none may start.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as any).layerDecodeRequests)).toEqual([]);

  // The web toolbar overlaps the overlay's top edge; click the control itself.
  await open.dispatchEvent('click');
  const panel = page.locator('.layers-panel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.layer-name')).toHaveText(['Right', 'Left']);
  expect(await page.evaluate(() => (window as any).layerDecodeRequests)).toEqual(['psd']);
  expect(errors).toEqual([]);
});
