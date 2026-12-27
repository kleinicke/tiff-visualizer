import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

const UPNG = createRequire(__filename)('upng-js');

/**
 * TIFFs from ImageJ open with the range they were saved with (written by
 * tifffile: a ramp to the right in 64 columns). Stored values never change.
 */

const status = (page: Page) => page.locator('#web-status-normalization');

/** Gray levels of the first row, painted. */
async function levels(page: Page): Promise<number[]> {
  const { png } = await automation(page, 'capture');
  const image = UPNG.decode(Uint8Array.from(Buffer.from(png, 'base64')).buffer);
  const rgba = new Uint8Array(UPNG.toRGBA8(image)[0]);
  return Array.from({ length: image.width }, (_unused, x) => rgba[x * 4]);
}

async function pick(page: Page, label: string) {
  await status(page).click();
  await page.locator('select[name=autoRange]').selectOption(label);
  await page.getByRole('button', { name: 'Apply' }).click();
}

for (const [name, step, saved, full] of [
  ['imagej_saved_range_uint16.tif', 100, [1000, 3000], [0, 6300]],
  ['imagej_saved_range_uint8.tif', 4, [50, 150], [0, 252]],
] as const) {
  test(`${name} opens with its saved range, and the full range can be picked`, async ({ page }) => {
    const problems = collectProblems(page);
    await captureViewerMessages(page);
    await openInViewer(page, `test-samples/${name}`);
    const shown = async (range: readonly number[]) => {
      await expect(status(page)).toContainText(`[${range[0]}, ${range[1]}]`);
      await expect.poll(async () => {
        const painted = await levels(page);
        return Math.max(...painted.map((level, x) =>
          Math.abs(level - 255 * Math.min(1, Math.max(0, (x * step - range[0]) / (range[1] - range[0]))))));
      }).toBeLessThan(1.5);
    };
    await shown(saved);
    await pick(page, 'Full range');
    await shown(full);
    await pick(page, 'Saved in ImageJ');
    await shown(saved);
    expect((await automation(page, 'pixel', { x: 60, y: 3 })).values).toEqual([60 * step]);
    expect(problems).toEqual([]);
  });
}

test('every channel of an ImageJ composite has its own saved range, and a picked range stays', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/imagej_saved_ranges_channels.tif');
  await expect(status(page)).toContainText('[1000, 3000]');
  await page.keyboard.press(']');
  await expect(status(page)).toContainText('[100, 500]');
  await pick(page, 'Full range');
  await expect(status(page)).toContainText('[0, 630]');
  // From the last channel back to the first.
  await page.keyboard.press(']');
  await expect(status(page)).toContainText('[0, 6300]');
});

test('another file does not take over the range', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/imagej_saved_range_uint16.tif');
  await expect(status(page)).toContainText('[1000, 3000]');
  await page.locator('#web-file-input').setInputFiles('test-samples/shapes_hyper.tif');
  await expect(status(page)).not.toContainText('[1000, 3000]');
});
