import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * Going back to the image just left shows its decoded samples again instead of
 * decoding the file a second time. `format-revisit.spec.ts` compares the
 * pictures; this file checks that no decoder ran, and that the dataset
 * controls still work on an image that came back this way.
 */
const PLAIN = ['e2e/pattern.sgi', 'standalone_rgb8.jxl', 'standalone_f32.jxl', 'standalone_gray16.jxr', 'standalone_rgb8.jp2',
  'scientific/synthetic-gradient.fits', 'scientific/synthetic-ct.dcm', 'scientific/synthetic-flim.sdt'];
const WITH_PLANES = ['synthetic-cube.fits', 'synthetic-stack.czi', 'synthetic-stack.nd2', 'synthetic-stack.lif', 'synthetic-stack-nc4.nc']
  .map(name => `scientific/${name}`);

async function recordDecoders(page: Page) {
  await captureViewerMessages(page);
  await page.addInitScript(() => {
    (window as any).__decodedWith = [];
    window.addEventListener('__testViewerMessage', event => {
      const message = (event as CustomEvent).detail;
      if (message.type === 'formatInfo') (window as any).__decodedWith.push(String(message.value?.decodedWith ?? ''));
    });
  });
}

const decoders = (page: Page) => page.evaluate(() => (window as any).__decodedWith as string[]);
/** The stored values and statistics of the top-left corner; every region gets its own id. */
const pixels = async (page: Page) => (await automation(page, 'region', { x: 0, y: 0, width: 4, height: 3 })).rows
  .map(({ roiId, ...row }: Record<string, unknown>) => row);

async function visitOther(page: Page) {
  const before = (await decoders(page)).length;
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/png_u8_rgb.png'));
  await expect.poll(async () => (await decoders(page)).length).toBeGreaterThan(before);
  await expect(page.locator('.filename-badge--loading')).toHaveCount(0);
}

async function goBack(page: Page) {
  const before = (await decoders(page)).length;
  await page.locator('.web-image-tab-select[data-image-index="0"]').click();
  await expect.poll(async () => (await decoders(page)).length).toBeGreaterThan(before);
  await expect(page.locator('.filename-badge--loading')).toHaveCount(0);
  return (await decoders(page)).slice(before);
}

/** Move the first plane slider to one end and wait for that plane. */
async function showPlane(page: Page, end: 'min' | 'max') {
  const before = (await decoders(page)).length;
  const slider = page.locator('.dataset-overlay input[type=range]').first();
  await slider.fill(String(await slider.getAttribute(end)));
  await slider.dispatchEvent('input');
  await expect.poll(async () => (await decoders(page)).length).toBeGreaterThan(before);
  await expect(page.locator('.dataset-overlay')).not.toHaveClass(/dataset-overlay--loading/);
}

for (const file of [...PLAIN, ...WITH_PLANES]) {
  test(`${path.basename(file)} comes back without a second decode`, async ({ page }) => {
    await recordDecoders(page);
    const problems = collectProblems(page);
    await openInViewer(page, `test-samples/${file}`);
    const shown = await pixels(page);
    await visitOther(page);
    expect(await goBack(page)).toEqual(['decoded-cache']);
    expect(await pixels(page)).toEqual(shown);
    expect(problems).toEqual([]);
  });
}

test('a generated TIFF overview comes back without decoding and can still load exact detail', async ({ page }) => {
  await recordDecoders(page);
  const problems = collectProblems(page);
  const { wideTiff } = require('../lib/wide-tiff.js');
  const { bytes, sample } = wideTiff(16, true, false);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'wide.tif', mimeType: 'image/tiff', buffer: bytes });
  await expect(page.locator('[data-resolution="preview"]')).toHaveText('1/16');
  await visitOther(page);
  expect(await goBack(page)).toEqual(['decoded-cache']);
  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, '*'));
  await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1');
  await expect(page.locator('[data-resolution="preview"]')).toHaveCount(0);
  await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
  const box = (await page.locator('.pyramid-scene').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2 + 5, box.y + box.height / 2 + 7);
  await expect.poll(async () => {
    const match = (await page.locator('#web-status-size').innerText()).match(/(\d+)x(\d+)\s+(\S+)/);
    return !!match && match[3] === String(sample(Number(match[1]), Number(match[2])));
  }).toBe(true);
  expect(problems).toEqual([]);
});

for (const file of WITH_PLANES) {
  test(`${path.basename(file)} still steps through its planes after coming back`, async ({ page }) => {
    await recordDecoders(page);
    const problems = collectProblems(page);
    await openInViewer(page, `test-samples/${file}`);
    const first = await pixels(page);
    await visitOther(page);
    expect(await goBack(page)).toEqual(['decoded-cache']);
    await showPlane(page, 'max');
    const last = await pixels(page);
    expect(last).not.toEqual(first);

    await visitOther(page);
    await goBack(page);
    if (file.endsWith('.nc')) {
      // NetCDF keeps the chosen slice for the session.
      expect(await pixels(page)).toEqual(last);
      await showPlane(page, 'min');
      expect(await pixels(page)).toEqual(first);
    } else {
      // The others open on their first plane again, as they always did.
      expect(await pixels(page)).toEqual(first);
      await showPlane(page, 'max');
      expect(await pixels(page)).toEqual(last);
    }
    expect(problems).toEqual([]);
  });
}
