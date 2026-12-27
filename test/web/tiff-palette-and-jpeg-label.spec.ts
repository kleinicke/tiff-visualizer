import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

// The page's service worker would fetch past the routes below.
test.use({ serviceWorkers: 'block' });

const REMOTE = 'https://tiff.test/';

async function openRemote(page: Page, name: string): Promise<void> {
  await page.route(REMOTE + '**', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' };
    if (route.request().method() === 'OPTIONS') { return route.fulfill({ status: 204, headers }); }
    const source = fs.readFileSync(path.resolve('test-samples', name));
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? '')!;
    const end = Math.min(Number(to), source.length - 1);
    await route.fulfill({ status: 206, body: source.subarray(Number(from), end + 1), headers: { ...headers, 'content-range': `bytes ${from}-${end}/${source.length}` } });
  });
  await page.goto('/?source=' + encodeURIComponent(REMOTE + name), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}

/** Point at a pixel of an image `width` x `height` large. */
async function hover(page: Page, x: number, y: number, width: number, height: number): Promise<void> {
  const box = (await page.locator('canvas.scale-to-fit').first().boundingBox())!;
  await page.mouse.move(box.x + box.width * (x + 0.5) / width, box.y + box.height * (y + 0.5) / height);
}

async function metadata(page: Page): Promise<string> {
  await page.evaluate(() => window.postMessage({ type: 'toggleMetadata' }, location.origin));
  const panel = page.locator('.metadata-panel').first();
  await expect(panel).toContainText('Bits/Sample');
  return panel.innerText();
}

for (const source of ['disk', 'a URL']) {
  test(`the readout names the class of a palette TIFF from ${source}`, async ({ page }) => {
    await captureViewerMessages(page);
    if (source === 'disk') { await openInViewer(page, 'test-samples/palette_classes_nodata.tif'); }
    else { await openRemote(page, 'palette_classes_nodata.tif'); }
    const status = page.locator('#web-status-size');
    // Classes 0 to 6, 12 pixels each. The nodata value 0 is a class as well,
    // and not a colour component: blue and green pixels are no nodata.
    for (const [column, text] of [[0, 'index 0 (000 000 000)'], [1, 'index 1 (000 000 255)'], [2, 'index 2 (000 160 000)'], [5, 'index 5 (255 255 255)']] as const) {
      await hover(page, column * 12 + 6, 4, 96, 64);
      await expect(status).toContainText(text);
    }
    expect((await automation(page, 'pixel', { x: 18, y: 4 })).values).toEqual([0, 0, 255]);
  });

  test(`a JPEG TIFF from ${source} that is wrongly called RGB has the colours of its JPEG`, async ({ page }) => {
    await captureViewerMessages(page);
    if (source === 'disk') { await openInViewer(page, 'test-samples/jpeg_ycbcr_tagged_rgb.tif'); }
    else { await openRemote(page, 'jpeg_ycbcr_tagged_rgb.tif'); }
    // The gradient that was encoded: red grows to the right, green downwards, blue to the left.
    for (const [x, y] of [[5, 5], [40, 30], [60, 20], [90, 60]]) {
      const values = (await automation(page, 'pixel', { x, y })).values as number[];
      [x * 2.6, y * 4, 255 - x * 2].forEach((expected, channel) =>
        expect(Math.abs(values[channel] - expected), `${x},${y} channel ${channel}: ${values[channel]}`).toBeLessThan(12));
    }
    expect(await metadata(page)).toContain('YCbCr, as the JPEG data states (the TIFF tag says RGB)');
  });
}

test('a JPEG TIFF whose tag is right gets no remark', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/jpeg_ycbcr_tiled.tif');
  expect(await metadata(page)).not.toContain('the TIFF tag says RGB');
});
