import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/**
 * A file cut short shows the part that is there, says how much that is, and
 * leaves the missing part out of the image's range.
 */
const CASES = [
  // 63 blocks of 16 rows: the chunks of the second half are missing.
  { file: 'test-samples/exr_zip_pool_f32.exr', keep: 0.5, unit: 'rows' },
  { file: 'test-samples/exr_pool_tiled.exr', keep: 0.6, unit: 'tiles' },
];

for (const { file, keep, unit } of CASES) {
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
    expect(Number.isFinite((await row(0)).mean)).toBe(true);
    expect((await row(height - 1)).count ?? 0).toBe(0);
    const notices = await page.evaluate(() => (window as any).__notices);
    expect(notices).toHaveLength(1);
    expect(notices[0].level).toBe('warning');
    expect(notices[0].message).toMatch(new RegExp(`^Only [\\d,]+ of [\\d,]+ ${unit} could be read\\. The file may be cut off or still being written`));
    expect(problems).toEqual([]);
  });
}
