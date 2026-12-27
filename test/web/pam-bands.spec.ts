import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Seven 16-bit bands of 40 x 30 pixels; band b holds 1000 (b + 1) + x. */
function pam(): Buffer {
  const raster = Buffer.alloc(40 * 30 * 7 * 2);
  for (let i = 0; i < 40 * 30; i++) {
    for (let band = 0; band < 7; band++) { raster.writeUInt16BE(1000 * (band + 1) + i % 40, (i * 7 + band) * 2); }
  }
  return Buffer.concat([Buffer.from('P7\nWIDTH 40\nHEIGHT 30\nDEPTH 7\nMAXVAL 65535\nENDHDR\n'), raster]);
}

test('a PAM with more than four bands shows each of them', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'bands.pam', mimeType: 'application/octet-stream', buffer: pam() });
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  const values = async () => (await automation(page, 'pixel', { x: 5, y: 7 })).values;
  expect(await values()).toEqual([1005]);

  const band = page.locator('[data-nav-key$=":Band"]');
  await expect(band).toBeVisible();
  await band.locator('input[type=range]').fill('1');
  await expect.poll(values).toEqual([2005]);
  const inspect = await automation(page, 'inspect');
  expect([inspect.width, inspect.height, inspect.sourceNumericType]).toEqual([40, 30, 'uint16']);
  expect(problems).toEqual([]);
});
