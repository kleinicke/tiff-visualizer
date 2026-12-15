import { test, expect } from '@playwright/test';

// Wider than a browser canvas can be, so only an overview and regions are decoded.
const WIDTH = 40000;
const HEIGHT = 640;
const TILE = 64;

/**
 * A tiled Modified Huffman TIFF of vertical stripes, 8 white then 8 black.
 * Every tile points at the same bytes, so the file stays tiny.
 */
function stripedFaxTiff(): Buffer {
  const row = '10011000101'.repeat(TILE / 16); // codes for "white 8", "black 8"
  const bytes = row.padEnd(Math.ceil(row.length / 8) * 8, '0').match(/.{8}/g)!.map(bits => parseInt(bits, 2));
  const tile = Buffer.concat(Array<Buffer>(TILE).fill(Buffer.from(bytes)));
  const tiles = Math.ceil(WIDTH / TILE) * Math.ceil(HEIGHT / TILE);

  const entries = 10;
  const offsetsAt = 8 + 2 + entries * 12 + 4;
  const countsAt = offsetsAt + tiles * 4;
  const dataAt = countsAt + tiles * 4;
  // tag, number of values, value or its position
  const tags = [[256, 1, WIDTH], [257, 1, HEIGHT], [258, 1, 1], [259, 1, 2], [262, 1, 0], [277, 1, 1],
    [322, 1, TILE], [323, 1, TILE], [324, tiles, offsetsAt], [325, tiles, countsAt]];
  const head = Buffer.alloc(dataAt);
  head.write('II');
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(entries, 8);
  tags.forEach(([tag, count, value], i) => {
    const at = 10 + i * 12;
    head.writeUInt16LE(tag, at);
    head.writeUInt16LE(4, at + 2);
    head.writeUInt32LE(count, at + 4);
    head.writeUInt32LE(value, at + 8);
  });
  for (let i = 0; i < tiles; i++) {
    head.writeUInt32LE(dataAt, offsetsAt + i * 4);
    head.writeUInt32LE(tile.length, countsAt + i * 4);
  }
  return Buffer.concat([head, tile]);
}

/** The red values of the first `count` pixels of a canvas row. */
function firstPixels(canvas: HTMLCanvasElement, count: number): number[] {
  const copy = document.createElement('canvas');
  copy.width = count;
  copy.height = 1;
  const context = copy.getContext('2d')!;
  context.drawImage(canvas, 0, 0, count, 1, 0, 0, count, 1);
  const data = context.getImageData(0, 0, count, 1).data;
  return Array.from({ length: count }, (_, i) => data[i * 4]);
}

test('opens a fax scan too large for a canvas as an overview with exact regions', async ({ page }) => {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'huge-fax.tif', mimeType: 'image/tiff', buffer: stripedFaxTiff() });

  const base = page.locator('canvas.pyramid-base');
  await expect(base).toHaveAttribute('width', '5000');
  await expect(base).toHaveAttribute('height', '80');
  // Eight source pixels per overview pixel: one stripe each.
  expect(await base.evaluate(firstPixels, 4)).toEqual([255, 0, 255, 0]);
  await expect(base).toHaveAttribute('data-smoothed', 'true');

  // With scroll-to-zoom on (the website default), the first step scrolls the page
  // sideways, which leaves the cursor over <html> rather than the body. The
  // wheel must keep zooming there.
  await page.mouse.move(640, 360);
  await page.keyboard.down('Control');
  for (let i = 0; i < 25; i++) { await page.mouse.wheel(0, -200); }
  await page.keyboard.up('Control');

  const region = page.locator('canvas.pyramid-tile').first();
  await expect(region).toBeAttached();
  // Source pixels, not averages: only black and white, in runs of eight.
  const pixels = await region.evaluate(firstPixels, 64);
  expect(new Set(pixels)).toEqual(new Set([0, 255]));
  const changes = pixels.flatMap((value, i) => i && value !== pixels[i - 1] ? [i] : []);
  expect(changes.slice(1).map((at, i) => at - changes[i])).toEqual(Array(changes.length - 1).fill(8));
  await expect(base).not.toHaveAttribute('data-smoothed', 'true');
});
