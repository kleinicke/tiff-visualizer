import { test, expect } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** A flat (uncompressed) 3x2 Radiance file; pixel `i` in file order has red mantissa `i + 1`. */
function radiance(resolution: string, format = '32-bit_rle_rgbe'): Buffer {
  const pixels = Buffer.alloc(6 * 4);
  for (let i = 0; i < 6; i++) { pixels.set([i + 1, 0, 0, 136], i * 4); }
  return Buffer.concat([Buffer.from(`#?RADIANCE\nFORMAT=${format}\n\n${resolution}\n`, 'latin1'), pixels]);
}

async function open(page: import('@playwright/test').Page, buffer: Buffer, name = 'variant.hdr') {
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'image/vnd.radiance', buffer });
}

test('a bottom-up, right-to-left Radiance file is shown upright', async ({ page }) => {
  const problems = collectProblems(page);
  await open(page, radiance('+Y 2 -X 3'));
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  // Stored first is the bottom row, right to left: the top-left pixel is the last one stored.
  const scale = 2 ** (136 - 128) / 256;
  const topLeft = await automation(page, 'pixel', { x: 0, y: 0 });
  const bottomRight = await automation(page, 'pixel', { x: 2, y: 1 });
  expect(topLeft.values[0]).toBeCloseTo(6 * scale, 5);
  expect(bottomRight.values[0]).toBeCloseTo(1 * scale, 5);
  expect(problems).toEqual([]);
});

test('.rgbe and .xyze files open as Radiance', async ({ page }) => {
  for (const kind of ['rgbe', 'xyze']) {
    await open(page, radiance('-Y 2 +X 3', `32-bit_rle_${kind}`), `variant.${kind}`);
    await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
    expect(await automation(page, 'inspect')).toMatchObject({ width: 3, height: 2 });
  }
});

test('a Radiance file the decoder rejects reports the decoder\'s reason', async ({ page }) => {
  const problems = collectProblems(page);
  await open(page, radiance('-Y 2 +X 3', '32-bit_rle_cmyk'));
  await expect(page.locator('body')).toContainText('Only FORMAT=32-bit_rle_rgbe', { timeout: 30_000 });
  expect(problems.filter(problem => problem.startsWith('pageerror'))).toEqual([]);
});
