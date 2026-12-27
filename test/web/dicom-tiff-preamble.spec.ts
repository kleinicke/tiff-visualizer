import { test, expect } from '@playwright/test';

/**
 * DICOM PS3.10 7.1 leaves the 128-byte preamble to the application and names a
 * TIFF header as one use, so a file can start with `II*\0` and still be DICOM.
 * Header sniffing must route it by the `DICM` marker at byte 128; sniffing the
 * TIFF magic first sent it to the TIFF decoder, which could not open it.
 */
function element(group: number, tag: number, vr: string, value: Buffer): Buffer {
  const long = ['OB', 'OW', 'OF', 'SQ', 'UT', 'UN'].includes(vr);
  const head = Buffer.alloc(long ? 12 : 8);
  head.writeUInt16LE(group, 0);
  head.writeUInt16LE(tag, 2);
  head.write(vr, 4, 'latin1');
  if (long) { head.writeUInt32LE(value.length, 8); } else { head.writeUInt16LE(value.length, 6); }
  return Buffer.concat([head, value]);
}
const us = (value: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };

function dicomWithTiffPreamble(size: number, value: number): Buffer {
  const preamble = Buffer.alloc(128);
  // Little-endian TIFF header pointing at an empty IFD right after it.
  Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]).copy(preamble);
  const pixels = Buffer.alloc(size * size * 2);
  for (let i = 0; i < size * size; i++) pixels.writeUInt16LE(value, i * 2);
  const meta = element(0x0002, 0x0010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0', 'latin1'));
  const groupLength = Buffer.alloc(4);
  groupLength.writeUInt32LE(meta.length);
  return Buffer.concat([
    preamble, Buffer.from('DICM', 'latin1'),
    element(0x0002, 0x0000, 'UL', groupLength), meta,
    element(0x0028, 0x0002, 'US', us(1)),
    element(0x0028, 0x0004, 'CS', Buffer.from('MONOCHROME2 ', 'latin1')),
    element(0x0028, 0x0010, 'US', us(size)),
    element(0x0028, 0x0011, 'US', us(size)),
    element(0x0028, 0x0100, 'US', us(16)),
    element(0x0028, 0x0101, 'US', us(16)),
    element(0x0028, 0x0102, 'US', us(15)),
    element(0x0028, 0x0103, 'US', us(0)),
    element(0x7fe0, 0x0010, 'OW', pixels),
  ]);
}

for (const name of ['dual-personality.dcm', 'dual-personality.tif']) test(`opens a DICOM file whose preamble holds a TIFF header as DICOM (${name})`, async ({ page }) => {
  const buffer = dicomWithTiffPreamble(32, 1234);
  expect(buffer.subarray(0, 4)).toEqual(Buffer.from([0x49, 0x49, 0x2a, 0x00]));
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/dicom', buffer });
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  const canvas = page.locator('body > canvas:not(.measure-overlay)');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2 + 1);
  await expect(page.locator('#web-status-size')).toContainText('1234');
});
