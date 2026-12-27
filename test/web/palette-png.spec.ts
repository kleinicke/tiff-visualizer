import { expect, test, type Page } from '@playwright/test';
import { deflateSync, crc32 } from 'node:zlib';

const PALETTE = [[0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0]];

/** A palette PNG whose left half is class 1 and right half class 3. */
function mask(depth: 2 | 8, width: number, height: number): Buffer {
  const chunk = (type: string, body: Buffer) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, 'latin1');
    body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([depth, 3, 0, 0, 0], 8);
  const packed = depth === 8 ? [1, 3] : [0b01010101, 0b11111111];
  const half = width * depth / 16;
  const row = Buffer.concat([Buffer.alloc(1), Buffer.alloc(half, packed[0]), Buffer.alloc(half, packed[1])]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('PLTE', Buffer.from(PALETTE.flat())),
    chunk('IDAT', deflateSync(Buffer.concat(Array<Buffer>(height).fill(row)))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const image = (page: Page) => page.locator('canvas.scale-to-fit, img.scale-to-fit').first();

async function hover(page: Page, at: number): Promise<void> {
  // The canvas that takes the place of the browser's own element may arrive at this moment.
  let box = await image(page).boundingBox();
  await expect.poll(async () => box ??= await image(page).boundingBox()).not.toBeNull();
  if (!box) { throw new Error('the image has no box'); }
  await page.mouse.move(box.x + box.width * at, box.y + box.height / 2);
}

async function menu(page: Page, item: string): Promise<void> {
  await image(page).click({ button: 'right' });
  await page.getByText(item, { exact: true }).click();
}

/** The colours drawn in the middle of both halves. */
const painted = (page: Page) => page.evaluate(() => {
  const source = document.querySelector<HTMLCanvasElement | HTMLImageElement>('canvas.scale-to-fit, img.scale-to-fit')!;
  const copy = document.createElement('canvas');
  [copy.width, copy.height] = source instanceof HTMLImageElement ? [source.naturalWidth, source.naturalHeight] : [source.width, source.height];
  const context = copy.getContext('2d')!;
  context.drawImage(source, 0, 0);
  return [0.25, 0.75].map(at => [...context.getImageData(copy.width * at, copy.height / 2, 1, 1).data.subarray(0, 3)].join(' '));
});

// The larger one stays the browser's own element until its samples are needed.
for (const [depth, width, height] of [[2, 64, 48], [8, 640, 480]] as const) {
  test(`reads the class numbers of a ${depth}-bit palette mask`, async ({ page }) => {
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'mask.png', mimeType: 'image/png', buffer: mask(depth, width, height) });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
    const status = page.locator('#web-status-size');
    await hover(page, 0.25);
    await expect(status).toContainText('index 1 (128 000 000)');
    await hover(page, 0.75);
    await expect(status).toContainText('index 3 (128 128 000)');

    await menu(page, 'Use Palette Index as Value');
    // The palette still paints the classes, while the samples are their numbers.
    await expect.poll(() => painted(page)).toEqual(['128 0 0', '128 128 0']);
    await hover(page, 0.75);
    await expect(status).toContainText('index 3 (128 128 000)');
    await page.evaluate(() => window.postMessage({ type: 'toggleMetadata' }, location.origin));
    const panel = page.locator('.metadata-panel');
    await expect(panel).toContainText(/Channels\s*1/);
    await expect(panel).toContainText(/Mean\s*2/);

    // A colormap paints the numbers; going back restores the colours.
    await page.evaluate(() => window.postMessage({ type: 'setDisplayColormap', colormap: 'labels' }, location.origin));
    await expect.poll(() => painted(page)).not.toEqual(['128 0 0', '128 128 0']);
    await page.evaluate(() => window.postMessage({ type: 'setDisplayColormap', colormap: 'none' }, location.origin));
    await menu(page, '✓ Use Palette Index as Value');
    await expect.poll(() => painted(page)).toEqual(['128 0 0', '128 128 0']);
    await expect(panel).toContainText(/Channels\s*3/);
  });
}
