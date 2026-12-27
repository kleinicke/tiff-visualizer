import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * A Blender-style multilayer EXR offers every layer and loose channel in the
 * "Channels" selector. The fixture's values come from its generator in
 * crates/image-decoders/src/formats/exr.rs (`fixture_sample`): channel k at
 * pixel i is (100k + i) / 8 - 20, and the depth is 1e10, NaN, then 2 + i/4.
 */
test('a multilayer EXR shows each layer and AOV from the Channels selector', async ({ page }) => {
  test.setTimeout(90_000);
  await captureViewerMessages(page);
  await page.addInitScript(() => {
    (window as any).fileReads = 0;
    const read = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function (file) {
      (window as any).fileReads++;
      return read.call(this, file);
    };
  });
  const problems = collectProblems(page);
  const { inspect } = await openInViewer(page, 'test-samples/exr_multilayer_aovs.exr');
  const fileReads = () => page.evaluate(() => (window as any).fileReads);
  const readsToOpen = await fileReads();
  const overlay = page.locator('.dataset-overlay');
  const select = overlay.locator('label', { hasText: /^Channels\b/ }).locator('select');
  await expect(select).toBeVisible();
  await expect(select.locator('option')).toHaveText([
    'ViewLayer.Combined.RGBA',
    'ViewLayer.Depth.Z',
    'ViewLayer.Normal.XYZ',
    'ViewLayer.Vector.W',
    'ViewLayer.Vector.X',
    'ViewLayer.Vector.Y',
    'ViewLayer.Vector.Z',
  ]);
  await expect(select).toHaveValue('0');

  const regionRow = async () => {
    const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height }).catch(() => null);
    const row = region?.rows?.[0];
    return row && [Math.round(row.mean * 1e4) / 1e4, row.min, row.max];
  };

  // ViewLayer.Vector.W is channel 8: 80 + i/8 over 48 pixels.
  await select.selectOption({ label: 'ViewLayer.Vector.W' });
  await expect.poll(regionRow, { timeout: 20_000 }).toEqual([82.9375, 80, 85.875]);

  // The depth pass: finite samples from 2.5 to the far background.
  await select.selectOption({ label: 'ViewLayer.Depth.Z' });
  await expect.poll(async () => (await regionRow())?.slice(1), { timeout: 20_000 }).toEqual([2.5, 1e10]);
  await expect(overlay).not.toHaveClass(/dataset-overlay--loading/);

  // Back to the default display, the combined colour.
  await select.selectOption({ index: 0 });
  await expect.poll(async () => (await automation(page, 'inspect'))?.channels, { timeout: 20_000 }).toBe(4);
  // Only the first pick reads the file again.
  expect(await fileReads()).toBe(readsToOpen + 1);
  expect(problems).toEqual([]);
});

/**
 * A multi-part EXR lists every part's channels, named by part. Values come
 * from `multipart_sample` in exr.rs: part p, channel c at pixel i is
 * 100p + 10c + i/4 - 50, and the depth part has a NaN at pixel 3.
 */
test('a multi-part EXR shows every part from the Channels selector', async ({ page }) => {
  test.setTimeout(90_000);
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  const { inspect } = await openInViewer(page, 'test-samples/exr_multipart_aovs.exr');
  const select = page.locator('.dataset-overlay').locator('label', { hasText: /^Channels\b/ }).locator('select');
  await expect(select.locator('option')).toHaveText(['beauty.RGBA', 'depth.Z', 'normal.XYZ', 'albedo.RGB']);

  const regionRow = async () => {
    const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height }).catch(() => null);
    const row = region?.rows?.[0];
    return row && [Math.round(row.mean * 1e4) / 1e4, row.min, row.max];
  };
  // The depth part: 50 + i/4 over 48 pixels, without the NaN at pixel 3.
  await select.selectOption({ label: 'depth.Z' });
  await expect.poll(regionRow, { timeout: 20_000 }).toEqual([Math.round((50 * 47 + (47 * 48 / 2 - 3) / 4) / 47 * 1e4) / 1e4, 50, 61.75]);
  await select.selectOption({ label: 'albedo.RGB' });
  await expect.poll(async () => (await automation(page, 'inspect'))?.channels, { timeout: 20_000 }).toBe(4);
  expect(problems).toEqual([]);
});

/**
 * Frames of a render sequence share their layers. The layer picked in one
 * frame is shown, by name, in the next one opened, including a revisit of
 * the previous frame; a file without that layer opens on its default view.
 */
test('the picked EXR layer carries over to the next frame', async ({ page }) => {
  test.setTimeout(90_000);
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const frame = fs.readFileSync(path.resolve('test-samples/exr_multilayer_aovs.exr'));
  await page.locator('#web-file-input').setInputFiles([
    { name: 'render_0001.exr', mimeType: 'image/x-exr', buffer: frame },
    { name: 'render_0002.exr', mimeType: 'image/x-exr', buffer: frame },
    { name: 'exr_zip_rgbaz_f32.exr', mimeType: 'image/x-exr', buffer: fs.readFileSync(path.resolve('test-samples/exr_zip_rgbaz_f32.exr')) },
  ]);
  const tabs = page.locator('.web-image-tab-select');
  await expect(tabs).toHaveCount(3, { timeout: 30_000 });
  const select = page.locator('.dataset-overlay').locator('label', { hasText: /^Channels\b/ }).locator('select');
  const selected = () => select.evaluate((element: HTMLSelectElement) => element.selectedOptions[0]?.textContent?.trim());
  const ready = () => expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });

  await tabs.nth(0).click();
  await ready();
  await select.selectOption({ label: 'ViewLayer.Depth.Z' });
  await expect.poll(async () => (await automation(page, 'inspect'))?.channels, { timeout: 20_000 }).toBe(1);

  await tabs.nth(1).click();
  await ready();
  await expect.poll(selected, { timeout: 20_000 }).toBe('ViewLayer.Depth.Z');
  await expect.poll(async () => (await automation(page, 'inspect'))?.channels).toBe(1);

  // The other file has no such layer and opens on its colour view.
  await tabs.nth(2).click();
  await ready();
  await expect.poll(selected, { timeout: 20_000 }).toBe('RGBA');

  // Picking the default view again stops carrying a layer over.
  await tabs.nth(1).click();
  await ready();
  await expect.poll(selected, { timeout: 20_000 }).toBe('ViewLayer.Depth.Z');
  await select.selectOption({ index: 0 });
  await expect.poll(async () => (await automation(page, 'inspect'))?.channels, { timeout: 20_000 }).toBe(4);
  await tabs.nth(0).click();
  await ready();
  await expect.poll(selected, { timeout: 20_000 }).toBe('ViewLayer.Combined.RGBA');

  // The frame just left is kept decoded for a quick return, but not when a
  // layer was picked since: returning shows the picked layer.
  await tabs.nth(1).click();
  await ready();
  const vectorW = async () => {
    const region = await automation(page, 'region', { x: 0, y: 0, width: 8, height: 6 }).catch(() => null);
    const row = region?.rows?.[0];
    return row && [Math.round(row.mean * 1e4) / 1e4, row.min, row.max];
  };
  await select.selectOption({ label: 'ViewLayer.Vector.W' });
  await expect.poll(vectorW, { timeout: 20_000 }).toEqual([82.9375, 80, 85.875]);
  await tabs.nth(0).click();
  await ready();
  await expect.poll(selected, { timeout: 20_000 }).toBe('ViewLayer.Vector.W');
  await expect.poll(vectorW, { timeout: 20_000 }).toEqual([82.9375, 80, 85.875]);
  expect(problems).toEqual([]);
});

/**
 * HTJ2K (OpenEXR 3.4+) needs the separately loaded codec module: the core
 * names the codec, and the file decodes on the main thread with the same Rust
 * reader. Every channel group must read exactly as the uncompressed twin that
 * OpenEXR wrote from its own decode (scripts/make-exr-htj2k-testdata.py).
 */
test('an HTJ2K EXR reads exactly as its uncompressed twin', async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  // Each file opens in a fresh context: the web host restores the previous
  // page's files into a new page of the same context.
  const readGroups = async (viewer: Page, file: string) => {
    await captureViewerMessages(viewer);
    const problems = collectProblems(viewer);
    const { inspect } = await openInViewer(viewer, file);
    const select = viewer.locator('.dataset-overlay').locator('label', { hasText: /^Channels\b/ }).locator('select');
    await expect(select.locator('option')).toHaveText(['RGBA', 'N', 'depth.Z']);
    const rows = [];
    // Every switch changes the channel count (1, 4, 1), so the poll below
    // waits for the new group; two 1-channel groups in a row could read the old one.
    for (const label of ['N', 'RGBA', 'depth.Z']) {
      await select.selectOption({ label });
      await expect.poll(async () => (await automation(viewer, 'inspect'))?.channels, { timeout: 20_000 })
        .toBe(label === 'RGBA' ? 4 : 1);
      const region = await automation(viewer, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
      // The statistics only: ROI ids and file names differ by design.
      const numbers = (row: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(row).filter(([, value]) => typeof value === 'number'));
      rows.push({ label, rows: (region?.rows ?? []).map(numbers) });
    }
    expect(problems).toEqual([]);
    return { size: [inspect.width, inspect.height], rows };
  };
  const ht = await readGroups(page, 'test-samples/exr_htj2k_scanline_ht.exr');
  const twin = await browser.newContext({ baseURL });
  const none = await readGroups(await twin.newPage(), 'test-samples/exr_htj2k_scanline_none.exr');
  await twin.close();
  expect(ht.size).toEqual([23, 40]);
  expect(ht.rows[0].rows[0]?.max).toBeGreaterThan(0);
  expect(ht).toEqual(none);
});

/** The decoder supplies an EXR's range, so no scan in the page announces it. */
test('the status bar shows the real range of an EXR in Auto mode', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/exr_multilayer_aovs.exr');
  const select = page.locator('.dataset-overlay label', { hasText: /^Channels\b/ }).locator('select');
  // The combined colour opens in gamma mode; Auto shows its range without alpha.
  await page.locator('#web-status-normalization').click();
  await page.locator('input[name=mode][value=auto]').check();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText(/^Auto-Norm: \[/)).toHaveText('Auto-Norm: [-7.5, 23.375]');
  await select.selectOption({ label: 'ViewLayer.Vector.W' });
  await expect(page.getByText(/^Auto-Norm: \[/)).toHaveText('Auto-Norm: [80, 85.875]');
});
