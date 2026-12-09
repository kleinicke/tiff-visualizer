import { test, expect } from '@playwright/test';

const WIDTH = 3400;
const HEIGHT = 4400;
const LINE_SPACING = 37;

/** An uncompressed single-strip grayscale TIFF that repeats one row. */
function tiff(bits: number, row: Buffer): Buffer {
  // width, height, bits, compression, photometric, strip offset, samples, rows per strip, strip bytes
  const tags = [[256, WIDTH], [257, HEIGHT], [258, bits], [259, 1], [262, bits === 1 ? 0 : 1], [273, 0], [277, 1], [278, HEIGHT], [279, row.length * HEIGHT]];
  const dataOffset = 8 + 2 + tags.length * 12 + 4;
  tags[5][1] = dataOffset;
  const head = Buffer.alloc(dataOffset);
  head.write('II');
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, value], i) => {
    const at = 10 + i * 12;
    head.writeUInt16LE(tag, at);
    head.writeUInt16LE(4, at + 2);
    head.writeUInt32LE(1, at + 4);
    head.writeUInt32LE(value, at + 8);
  });
  return Buffer.concat([head, ...Array<Buffer>(HEIGHT).fill(row)]);
}

/** One-pixel vertical lines, black on white. */
function hairlineTiff(): Buffer {
  const row = Buffer.alloc(Math.ceil(WIDTH / 8)); // WhiteIsZero: set bits are black
  for (let x = LINE_SPACING; x < WIDTH; x += LINE_SPACING) { row[x >> 3] |= 0x80 >> (x & 7); }
  return tiff(1, row);
}

function rampTiff(): Buffer {
  return tiff(8, Buffer.from(Array.from({ length: WIDTH }, (_, x) => x % 256)));
}

test('keeps every one-pixel line visible in a fitted 1-bit scan', async ({ page }) => {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'hairlines.tif', mimeType: 'image/tiff', buffer: hairlineTiff() });
  const canvas = page.locator('canvas.scale-to-fit[width="3400"]');
  await expect(canvas).toHaveAttribute('data-smoothed', 'true');

  // Darkness along one screen row: sampling would give a few black lines and
  // lose the rest, averaging gives every line the same total ink.
  const shot = await canvas.screenshot();
  const lines = await page.evaluate(async base64 => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const copy = document.createElement('canvas');
    copy.width = image.width;
    copy.height = image.height;
    const context = copy.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const row = context.getImageData(0, Math.floor(image.height / 2), image.width, 1).data;
    const found: number[] = [];
    let ink = 0;
    for (let x = 2; x < image.width - 2; x++) {
      const darkness = 255 - row[x * 4];
      if (darkness > 4) { ink += darkness; } else if (ink) { found.push(ink); ink = 0; }
    }
    return found;
  }, shot.toString('base64'));
  expect(lines.length).toBe(Math.floor((WIDTH - 1) / LINE_SPACING));
  // A line that sampling hits comes out nearly black.
  expect(Math.max(...lines)).toBeLessThan(128);

  // The picker's pixels are the original ones, and zooming in shows them again.
  expect(await canvas.evaluate((element: HTMLCanvasElement) => {
    const copy = document.createElement('canvas');
    const context = copy.getContext('2d')!;
    context.drawImage(element, 37, 100, 1, 1, 0, 0, 1, 1);
    return context.getImageData(0, 0, 1, 1).data[0];
  })).toBe(0);
  const image = page.locator('canvas[width="3400"]');
  await page.mouse.move(640, 360);
  await page.keyboard.down('Control');
  for (let i = 0; i < 30; i++) { await page.mouse.wheel(0, -200); }
  await page.keyboard.up('Control');
  await expect(image).not.toHaveAttribute('data-smoothed', 'true');
});

test('leaves a grayscale image to the browser', async ({ page }) => {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'ramp.tif', mimeType: 'image/tiff', buffer: rampTiff() });
  const canvas = page.locator('canvas.scale-to-fit[width="3400"]');
  await expect(canvas).toBeVisible();
  // Longer than the delay after which a two-colour image has been smoothed.
  await page.waitForTimeout(1000);
  await expect(canvas).not.toHaveAttribute('data-smoothed', 'true');
});
