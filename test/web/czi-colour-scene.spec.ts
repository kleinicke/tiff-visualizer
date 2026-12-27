import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';

import { cziFile, type CziTestTile } from './czi-file';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** 25 megapixels of colour take 300 MB as floats, so only an overview is held. */
test('a large colour CZI opens as a scene and reads exact values on hover', async ({ page }, testInfo) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  // The stored overview says 200 everywhere; the full picture has its own values.
  const tiles: CziTestTile[] = [{ x: 0, y: 0, width: 5000, height: 5000, factor: 8, fill: 200 }];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) tiles.push({ x: x * 1000, y: y * 1000, width: 1000, height: 1000, fill: 10 + y * 5 + x });
  const file = testInfo.outputPath('slide.czi');
  writeFileSync(file, cziFile(tiles, { pixels: 'Bgr24' }));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(file);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const inspect = await automation(page, 'inspect');
  expect([inspect.fullWidth, inspect.fullHeight]).toEqual([5000, 5000]);
  await page.mouse.move(640, 368);
  // The middle tile holds 10 + 2 * 5 + 2.
  await expect(page.getByLabel('Image status and display controls')).toContainText('22 22 22');
  expect(problems).toEqual([]);
});
