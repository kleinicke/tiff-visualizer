import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { automation, captureViewerMessages } from './viewer-automation';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { damagedHeaderFiles } = require('../damaged-header-files.cjs');

/**
 * Damaged headers that declare enormous or empty rasters over a few bytes of
 * data must fail quickly with a message, without reserving gigabytes (a
 * 60000 x 60000 TIFF once left 3.7 GB allocated by the geotiff.js fallback),
 * and the next file must open normally. The files are shared with the
 * JetBrains and Python host runs (test/damaged-header-files.cjs).
 */
const directory = path.join(os.tmpdir(), `tiff-damaged-headers-${process.pid}`);

const FILES: Record<string, Buffer> = damagedHeaderFiles();

test.beforeAll(() => {
  fs.mkdirSync(directory, { recursive: true });
  for (const [name, bytes] of Object.entries(FILES)) fs.writeFileSync(path.join(directory, name), bytes);
});
test.afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

for (const name of Object.keys(FILES)) {
  test(`${name} fails cleanly without reserving its declared size`, async ({ page }) => {
    await captureViewerMessages(page);
    let crashed = false;
    page.on('crash', () => { crashed = true; });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('#web-file-input').setInputFiles(path.join(directory, name));
    await expect(page.locator('body')).toHaveClass(/(^|\s)error(\s|$)/, { timeout: 30_000 });
    await expect(page.locator('.image-load-error')).not.toBeEmpty();
    expect(crashed).toBe(false);

    await page.locator('#web-file-input').setInputFiles('test-samples/png_u16_gray.png');
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 20_000 });
    expect((await automation(page, 'inspect')).typeMax).toBe(65535);
    const heapMB = await page.evaluate(() => ((performance as any).memory?.usedJSHeapSize ?? 0) / 1e6);
    expect(heapMB, 'JavaScript heap after the damaged file').toBeLessThan(512);
  });
}
