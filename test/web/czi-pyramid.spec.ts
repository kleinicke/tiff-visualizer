import { test, expect } from '@playwright/test';
import fs from 'node:fs';

import { cziFile } from './czi-file';

/**
 * A CZI mosaic too large to hold whole opens as a pyramid scene from ranged
 * reads (media/modules/czi-processor.ts): the stored overview level first,
 * finer regions on zoom. The file here is sparse — two 64x64 tiles 8000
 * pixels apart make a 57 MP plane in a few KB — with one stored 1/16 tile.
 */

function sparseMosaic(): Buffer {
  return cziFile([
    { x: 0, y: 0, width: 64, height: 64, factor: 1 },
    { x: 8000, y: 7000, width: 64, height: 64, factor: 1 },
    { x: 0, y: 0, width: 8064, height: 7064, factor: 16 },
  ]);
}

test('a huge CZI mosaic opens as a pyramid scene and refines on zoom', async ({ page }, testInfo) => {
  const file = testInfo.outputPath('sparse-mosaic.czi');
  fs.writeFileSync(file, sparseMosaic());
  const logs: string[] = [];
  const errors: string[] = [];
  page.on('console', message => logs.push(message.text()));
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(file);
  const scene = page.locator('.pyramid-scene');
  await expect(scene).toBeVisible({ timeout: 15000 });
  await expect(scene).toHaveAttribute('data-scene-width', '8064');
  await expect(scene).toHaveAttribute('data-scene-height', '7064');
  expect(logs.some(line => line.includes('ranged read failed'))).toBe(false);
  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, '*'));
  await expect.poll(() => logs.some(line => line.includes('[Tiles] painted Full')), { timeout: 15000 }).toBe(true);
  // The missing blocks paint one by one, not as one rectangle.
  await expect.poll(() => logs.filter(line => /\[Tiles\] painted Full .*512x512 at/.test(line)).length).toBeGreaterThan(1);
  expect(errors).toEqual([]);
});
