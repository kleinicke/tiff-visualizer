import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/**
 * A file cut short shows the part that is there, says how much that is, and
 * leaves the missing part out of the image's range.
 */
const CASES: { file: string; keep: number; unit: string; bottomUp?: boolean; zeros?: boolean }[] = [
  // 63 blocks of 16 rows: the chunks of the second half are missing.
  { file: 'test-samples/exr_zip_pool_f32.exr', keep: 0.5, unit: 'rows' },
  { file: 'test-samples/exr_pool_tiled.exr', keep: 0.6, unit: 'tiles' },
  { file: 'test-samples/hdr_pool_rgb.hdr', keep: 0.5, unit: 'rows' },
  // PFM stores its bottom row first.
  { file: 'test-samples/pfm_color.pfm', keep: 0.5, unit: 'rows', bottomUp: true },
  { file: 'test-samples/test.pgm', keep: 0.8, unit: 'rows', zeros: true },
  { file: 'test-samples/rgba.pam', keep: 0.7, unit: 'rows', zeros: true },
  // One uncompressed strip, 40 strips for the worker pool, and tiles.
  { file: 'test-samples/pred_ref_u16.tif', keep: 0.7, unit: 'rows', zeros: true },
  { file: 'test-samples/strip_pool_rgb8.tif', keep: 0.6, unit: 'rows', zeros: true },
  { file: 'test-samples/strip_pool_rgbf32.tif', keep: 0.6, unit: 'rows' },
  { file: 'test-samples/zstd_tiled_f32.tif', keep: 0.6, unit: 'tiles' },
];

for (const { file, keep, unit, bottomUp, zeros } of CASES) {
  test(`${path.basename(file)} cut to ${keep * 100}% shows its readable part`, async ({ page }) => {
    test.setTimeout(60_000);
    const problems = collectProblems(page);
    await captureViewerMessages(page);
    await page.addInitScript(() => {
      (window as any).__notices = [];
      window.addEventListener('__testViewerMessage', event => {
        const message = (event as CustomEvent).detail;
        if (message.type === 'showMessage') (window as any).__notices.push(message);
      });
    });
    await page.goto('/');
    const bytes = fs.readFileSync(file);
    await page.locator('#web-file-input').setInputFiles({
      name: path.basename(file), mimeType: 'application/octet-stream', buffer: bytes.subarray(0, Math.floor(bytes.length * keep)),
    });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
    const { width, height } = await automation(page, 'inspect');
    const row = async (y: number) => (await automation(page, 'region', { x: 0, y, width, height: 1 })).rows[0];
    const [present, missing] = bottomUp ? [height - 1, 0] : [0, height - 1];
    expect(Number.isFinite((await row(present)).mean)).toBe(true);
    // Integer formats have no value for "nothing here"; their missing rows are 0.
    if (zeros) { expect((await row(missing)).max).toBe(0); }
    else { expect((await row(missing)).count ?? 0).toBe(0); }
    const notices = await page.evaluate(() => (window as any).__notices);
    expect(notices).toHaveLength(1);
    expect(notices[0].level).toBe('warning');
    expect(notices[0].message).toMatch(new RegExp(`^Only [\\d,]+ of [\\d,]+ ${unit} could be read\\. The file may be cut off or still being written`));
    expect(problems).toEqual([]);
  });
}
