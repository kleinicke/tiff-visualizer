import { createHash } from 'node:crypto';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/**
 * Several files open as tabs share one viewer. Hopping between tabs faster
 * than they decode must land on the last tab clicked, and revisiting a tab
 * (from the decoded-image cache or by decoding again) must show the same
 * samples and the same rendered pixels as opening that file on its own.
 */
const FILES = [
  'test-samples/house.tif',
  'test-samples/png_rgba8_partial_alpha.png',
  'test-samples/exr_zip_rgba_half_id.exr',
  'test-samples/scientific/synthetic-ct.dcm',
  'test-samples/standalone_f32.jxl',
  'test-samples/hdr_pool_rgb.hdr',
  'test-samples/palette.tif',
];

async function shown(page: Page) {
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  // Let a superseded decode finish so it would show if it wrongly installed itself.
  await page.waitForTimeout(800);
  const image = await automation(page, 'inspect');
  const samples = [];
  for (const [fx, fy] of [[0, 0], [0.5, 0.5], [0.9, 0.3], [0.2, 0.8]]) {
    const pixel = await automation(page, 'pixel', {
      x: Math.floor(fx * (image.width - 1)),
      y: Math.floor(fy * (image.height - 1)),
    });
    samples.push(pixel.values.map((value: number) => (Number.isFinite(value) ? value : String(value))));
  }
  const capture = await automation(page, 'capture');
  return {
    size: [image.width, image.height, image.channels],
    numeric: [image.sourceNumericType, image.typeMax],
    samples,
    render: [capture.width, capture.height, createHash('sha1').update(capture.png).digest('hex')],
  };
}

test('tab hops land on the last tab and every revisited tab matches a fresh open', async ({ page }) => {
  test.setTimeout(240_000);
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  const fresh = new Map<string, Awaited<ReturnType<typeof shown>>>();
  for (const file of FILES) {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('#web-file-input').setInputFiles(path.resolve(file));
    fresh.set(path.basename(file), await shown(page));
  }

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(FILES.map(file => path.resolve(file)));
  const tabs = page.locator('.web-image-tab-select');
  await expect(tabs).toHaveCount(FILES.length, { timeout: 30_000 });
  await shown(page);
  const names = (await tabs.allTextContents()).map(name => name.trim());
  const expected = (index: number) => {
    const name = [...fresh.keys()].find(key => names[index].includes(key));
    expect(name, `tab ${names[index]}`).toBeTruthy();
    return fresh.get(name!);
  };

  const hops = [3, 0, 5, 2, 6, 1, 4];
  for (const index of hops) {
    await tabs.nth(index).click();
    await page.waitForTimeout(20);
  }
  expect(await shown(page), `after hopping, ${names[hops.at(-1)!]}`).toEqual(expected(hops.at(-1)!));

  for (let index = 0; index < FILES.length; index++) {
    await tabs.nth(index).click();
    expect(await shown(page), names[index]).toEqual(expected(index));
  }
  expect(problems).toEqual([]);
});
