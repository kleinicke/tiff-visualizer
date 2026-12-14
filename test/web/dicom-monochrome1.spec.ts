import { test, expect } from '@playwright/test';

const SIZE = 64;

function element(group: number, tag: number, vr: string, value: Buffer): Buffer {
  const long = ['OB', 'OW', 'OF', 'SQ', 'UT', 'UN'].includes(vr);
  const head = Buffer.alloc(long ? 12 : 8);
  head.writeUInt16LE(group, 0);
  head.writeUInt16LE(tag, 2);
  head.write(vr, 4, 'latin1');
  if (long) { head.writeUInt32LE(value.length, 8); } else { head.writeUInt16LE(value.length, 6); }
  return Buffer.concat([head, value]);
}
const text = (value: string) => Buffer.from(value.length % 2 ? `${value} ` : value, 'latin1');
const uid = (value: string) => Buffer.from(value.length % 2 ? `${value}\0` : value, 'latin1');
const us = (value: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };

/** A 16-bit MONOCHROME1 DICOM whose left half stores 0 and right half 1000. */
function monochrome1Dicom(): Buffer {
  const pixels = Buffer.alloc(SIZE * SIZE * 2);
  for (let y = 0; y < SIZE; y++) {
    for (let x = SIZE / 2; x < SIZE; x++) { pixels.writeUInt16LE(1000, (y * SIZE + x) * 2); }
  }
  const meta = Buffer.concat([
    element(0x0002, 0x0001, 'OB', Buffer.from([0, 1])),
    element(0x0002, 0x0010, 'UI', uid('1.2.840.10008.1.2.1')),
  ]);
  const groupLength = Buffer.alloc(4);
  groupLength.writeUInt32LE(meta.length);
  return Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM', 'latin1'),
    element(0x0002, 0x0000, 'UL', groupLength), meta,
    element(0x0028, 0x0002, 'US', us(1)),
    element(0x0028, 0x0004, 'CS', text('MONOCHROME1')),
    element(0x0028, 0x0010, 'US', us(SIZE)),
    element(0x0028, 0x0011, 'US', us(SIZE)),
    element(0x0028, 0x0100, 'US', us(16)),
    element(0x0028, 0x0101, 'US', us(16)),
    element(0x0028, 0x0102, 'US', us(15)),
    element(0x0028, 0x0103, 'US', us(0)),
    element(0x7fe0, 0x0010, 'OW', pixels),
  ]);
}

test('paints MONOCHROME1 DICOM inverted and reads stored values', async ({ page }) => {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({
    name: 'monochrome1.dcm', mimeType: 'application/dicom', buffer: monochrome1Dicom(),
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
    const [zero, larger] = await painted();
    return zero === 255 && larger < 255;
  }).toBe(true);

  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.5);
  await page.mouse.move(box.x + box.width * 0.75 + 1, box.y + box.height * 0.5 + 1);
  await expect(page.locator('#web-status-size')).toContainText('1000');
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.5);
  await page.mouse.move(box.x + box.width * 0.25 + 1, box.y + box.height * 0.5 + 1);
  await expect(page.locator('#web-status-size')).not.toContainText('1000');
});
