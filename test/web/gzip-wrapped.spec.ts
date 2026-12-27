import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/** `image.tif.gz` opens as the TIFF inside, whichever decoder reads it. */
const sample = (file: string) => path.resolve('test-samples', file);
const packed = (name: string, bytes: Buffer) => ({ name, mimeType: 'application/gzip', buffer: bytes });

async function picture(page: Page) {
  const { width, height, channels } = await automation(page, 'inspect');
  const { rows } = await automation(page, 'region', { x: 0, y: 0, width, height });
  return { width, height, channels, rows: rows.map(({ roiId, fileName, ...row }: Record<string, unknown>) => row) };
}

async function openBytes(page: Page, name: string, bytes: Buffer) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(packed(name, bytes));
}

const FILES = ['house.tif', 'cog_pyramid_detail.tif', 'exr_piz_rgbz.exr', 'binary-test.pgm', 'npy_u16_gray.npy',
  'pfm_color.pfm', 'test.ppm', 'rgba.pam', 'scientific/synthetic-temperature.nc', 'scientific/synthetic-temperature-nc4.nc', 'scientific/synthetic-ct.dcm'];
for (const file of FILES) {
  test(`${path.basename(file)}.gz shows the file inside`, async ({ page }) => {
    await captureViewerMessages(page);
    const problems = collectProblems(page);
    await openInViewer(page, sample(file));
    const plain = await picture(page);
    await openBytes(page, `${path.basename(file)}.gz`, gzipSync(readFileSync(sample(file))));
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/);
    expect(await picture(page)).toEqual(plain);
    expect(problems).toEqual([]);
  });
}

test('pages of a compressed TIFF, and coming back to it, use the file inside', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  const lastPage = async () => {
    const first = await picture(page);
    const slider = page.locator('.dataset-overlay input[type=range]').first();
    await slider.fill(String(await slider.getAttribute('max')));
    await slider.dispatchEvent('input');
    await expect.poll(() => picture(page).catch(() => first)).not.toEqual(first);
    return { first, last: await picture(page) };
  };
  await openInViewer(page, sample('multipage_rgb_depth_mask.tif'));
  const plain = await lastPage();
  await openBytes(page, 'pages.tif.gz', gzipSync(readFileSync(sample('multipage_rgb_depth_mask.tif'))));
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/);
  await page.locator('#web-file-input').setInputFiles(sample('png_u8_rgb.png'));
  await expect.poll(() => picture(page).catch((): null => null)).not.toEqual(plain.first);
  await page.locator('.web-image-tab-select[data-image-index="0"]').click();
  await expect.poll(() => picture(page).catch((): null => null)).toEqual(plain.first);
  expect(await lastPage()).toEqual(plain);
  expect(problems).toEqual([]);
});

test('a file of several gzip members, or that is not compressed after all, opens too', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, sample('house.tif'));
  const plain = await picture(page);
  const bytes = readFileSync(sample('house.tif'));
  for (const buffer of [Buffer.concat([gzipSync(bytes.subarray(0, 5000)), gzipSync(bytes.subarray(5000))]), bytes]) {
    await openBytes(page, 'house.tif.gz', buffer);
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/);
    expect(await picture(page)).toEqual(plain);
  }
});

test('a cut gzip file says what is wrong', async ({ page }) => {
  const bytes = gzipSync(readFileSync(sample('house.tif')));
  await openBytes(page, 'house.tif.gz', bytes.subarray(0, bytes.length / 2));
  await expect(page.locator('body')).toContainText(/gzip compression is damaged or cut short/);
});
