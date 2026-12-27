import { test, expect } from '@playwright/test';
import { captureViewerMessages, openInViewer, automation } from './viewer-automation';

/**
 * Large tile-compressed FITS pictures are decoded in bands on the worker pool
 * (media/modules/fits-bands.ts). The samples must equal the single decode's,
 * and a file that cannot be split must still open.
 */
for (const { name, bands } of [
  { name: 'synthetic-float-dither.fits.fz', bands: true },
  { name: 'synthetic-hcompress-smooth.fits.fz', bands: true },
  { name: 'synthetic-mask-plio.fits.fz', bands: true },
  { name: 'synthetic-cube-rice.fits.fz', bands: false },
]) {
  test(`${name} decodes to the same samples ${bands ? 'in bands' : 'without bands'}`, async ({ page }) => {
    const logs: string[] = [];
    page.on('console', message => { if (message.text().includes('FITS tiles decoded in')) logs.push(message.text()); });
    await captureViewerMessages(page);
    const samples = [];
    for (const minimum of [0, 1e12]) {
      await page.addInitScript(bytes => { (globalThis as any).__tiffVisualizerFitsBandsMinBytes = bytes; }, minimum);
      const { inspect } = await openInViewer(page, `test-samples/scientific/${name}`);
      const region = await automation(page, 'region', { x: 0, y: 0, width: Math.min(256, inspect.width), height: Math.min(256, inspect.height) });
      const statistics = region.rows.map((row: Record<string, unknown>) => ({ ...row, roiId: undefined }));
      const pixels = [];
      for (let i = 0; i < 40; i++) {
        pixels.push((await automation(page, 'pixel', { x: i * 7 % inspect.width, y: i % inspect.height })).values);
      }
      const { width, height, sourceNumericType, typeMax } = inspect;
      samples.push({ width, height, sourceNumericType, typeMax, pixels, statistics });
      expect(logs, 'bands only when asked for').toHaveLength(bands ? 1 : 0);
    }
    expect(samples[0]).toEqual(samples[1]);
  });
}
