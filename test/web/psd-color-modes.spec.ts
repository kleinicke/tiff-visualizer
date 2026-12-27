import * as path from 'node:path';

import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages } from './viewer-automation';

/**
 * ag-psd refuses Lab, duotone and multichannel documents outright ("Color
 * mode not supported"), so they did not open at all. Their composite now
 * decodes in Rust, without layers: Lab converted to sRGB, the others shown as
 * their first channel in gray. 16-bit documents keep 16-bit samples.
 */

const canvas = 'body > canvas:not(.measure-overlay)';

async function pixel(page: import('@playwright/test').Page, x: number, y: number): Promise<number[]> {
  return page.locator(canvas).evaluate((element: HTMLCanvasElement, [px, py]) => {
    const copy = document.createElement('canvas');
    copy.width = element.width;
    copy.height = element.height;
    const context = copy.getContext('2d')!;
    context.drawImage(element, 0, 0);
    return Array.from(context.getImageData(px, py, 1, 1).data);
  }, [x, y]);
}

test('a Lab PSD opens as its sRGB composite', async ({ page }) => {
  await page.goto('/');
  // 16x8 of Lab (136, 180, 60): L 53, a +52, b -68, a violet.
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/psd_lab_8bit.psd'));
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => page.locator(canvas).evaluate((e: HTMLCanvasElement) => e.width)).toBe(16);
  const [r, g, b] = await pixel(page, 8, 4);
  // littleCMS gives 162, 91, 247.
  expect(Math.abs(r - 162)).toBeLessThanOrEqual(2);
  expect(Math.abs(g - 91)).toBeLessThanOrEqual(2);
  expect(Math.abs(b - 247)).toBeLessThanOrEqual(2);
});

test('a duotone PSD opens as its gray composite', async ({ page }) => {
  await page.goto('/');
  // 16x8, gray x * 16.
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/psd_duotone_8bit.psd'));
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => page.locator(canvas).evaluate((e: HTMLCanvasElement) => e.width)).toBe(16);
  expect((await pixel(page, 5, 2)).slice(0, 3)).toEqual([80, 80, 80]);
});

test('a 16-bit Lab PSD opens as 16-bit sRGB samples', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  // The same violet stored at 16 bits as PackBits rows.
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/psd_lab_16bit.psd'));
  await expect(page.locator('body')).toHaveClass(/ready/);
  const inspect = await automation(page, 'inspect');
  expect([inspect.width, inspect.height, inspect.sourceNumericType, inspect.typeMax]).toEqual([16, 8, 'uint16', 65535]);
  const [r, g, b, a] = (await automation(page, 'pixel', { x: 8, y: 4 })).values as number[];
  expect(Math.abs(r / 257 - 162)).toBeLessThanOrEqual(2);
  expect(Math.abs(g / 257 - 91)).toBeLessThanOrEqual(2);
  expect(Math.abs(b / 257 - 247)).toBeLessThanOrEqual(2);
  expect(a).toBe(65535);
});
