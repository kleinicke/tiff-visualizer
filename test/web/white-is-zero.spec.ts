import { test, expect } from '@playwright/test';

const SIZE = 64;

/** A WhiteIsZero TIFF whose left half stores 0 and right half a fifth of the range. */
function whiteIsZeroTiff(bits: 8 | 16, packBits: boolean): Buffer {
  const rowBytes = SIZE * bits / 8;
  const row = Buffer.alloc(rowBytes);
  for (let x = SIZE / 2; x < SIZE; x++) {
    if (bits === 8) { row[x] = 51; } else { row.writeUInt16LE(13107, x * 2); }
  }
  // PackBits: one literal run per row (a run holds at most 128 bytes).
  const encoded = packBits ? Buffer.concat([Buffer.from([rowBytes - 1]), row]) : row;
  const strip = Buffer.concat(Array<Buffer>(SIZE).fill(encoded));

  const tags = [[256, SIZE], [257, SIZE], [258, bits], [259, packBits ? 32773 : 1], [262, 0],
    [273, 0], [277, 1], [278, SIZE], [279, strip.length]];
  const head = Buffer.alloc(8 + 2 + tags.length * 12 + 4);
  tags[5][1] = head.length;
  head.write('II');
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, value], i) => {
    const at = 10 + i * 12;
    head.writeUInt16LE(tag, at);
    head.writeUInt16LE(tag === 273 || tag === 279 ? 4 : 3, at + 2);
    head.writeUInt32LE(1, at + 4);
    head.writeUInt32LE(value, at + 8);
  });
  return Buffer.concat([head, strip]);
}

for (const bits of [8, 16] as const) {
  for (const packBits of [false, true]) {
    test(`paints ${bits}-bit WhiteIsZero inverted and reads stored values (${packBits ? 'PackBits' : 'uncompressed'})`, async ({ page }) => {
      await page.goto('/');
      await page.locator('#web-file-input').setInputFiles({
        name: 'white-is-zero.tif', mimeType: 'image/tiff', buffer: whiteIsZeroTiff(bits, packBits),
      });
      await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });

      const canvas = page.locator('body > canvas:not(.measure-overlay)');
      const painted = () => canvas.evaluate((source: HTMLCanvasElement) => {
        const copy = document.createElement('canvas');
        copy.width = source.width;
        copy.height = source.height;
        const context = copy.getContext('2d')!;
        context.drawImage(source, 0, 0);
        return [8, source.width - 8].map(x => context.getImageData(x, 8, 1, 1).data[0]);
      });
      // Stored 0 is white, the larger stored value is darker.
      await expect.poll(async () => {
        const [zero, fifth] = await painted();
        return zero === 255 && fifth < 255;
      }).toBe(true);

      const box = (await canvas.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.5);
      await page.mouse.move(box.x + box.width * 0.75 + 1, box.y + box.height * 0.5 + 1);
      await expect(page.locator('#web-status-size')).toContainText(bits === 8 ? '51' : '13107');
    });
  }
}
