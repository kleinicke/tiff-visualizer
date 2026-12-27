import * as path from 'node:path';

import { expect, test } from '@playwright/test';
import { buildSync } from 'esbuild';

/** Two halves, exported by the viewer's own writer. */
async function xcfFile() {
  // Playwright does not resolve the module's own `.js` imports to TypeScript.
  const bundle = buildSync({ entryPoints: [path.resolve('media/modules/xcf-writer.ts')], bundle: true, format: 'cjs', write: false });
  const loaded = { exports: {} as typeof import('../../media/modules/xcf-writer') };
  new Function('module', 'exports', bundle.outputFiles[0].text)(loaded, loaded.exports);
  const { writeLayerStackAsXcf } = loaded.exports;
  const half = (name: string, offsetX: number, color: number[]) => ({
    id: name, name, kind: 'raster', width: 16, height: 32, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal',
    offsetX, offsetY: 0, data: Uint8Array.from({ length: 16 * 32 * 4 }, (_, index) => color[index % 4]),
  }) as any;
  const { data } = writeLayerStackAsXcf([half('Left', 0, [200, 0, 0, 255]), half('Right', 16, [0, 0, 200, 255])], 32, 32);
  return { name: 'halves.xcf', mimeType: 'application/octet-stream', buffer: Buffer.from(data) };
}

/**
 * A PSD's layer rasters are canvas-sized RGBA each (300 MB for three layers
 * of a 5000² document), so they decode only when the Layers view opens. The
 * overlay still offers them, counted from the document structure.
 */
for (const { format, file } of [
  { format: 'psd', file: async () => path.resolve('test-samples/e2e/pattern.psd') },
  { format: 'xcf', file: xcfFile },
]) test(`a ${format.toUpperCase()} decodes its layers only when Layers opens`, async ({ page }) => {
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
  await page.locator('#web-file-input').setInputFiles(await file());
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
  expect(await page.evaluate(() => (window as any).layerDecodeRequests)).toEqual([format]);
  expect(errors).toEqual([]);
});
