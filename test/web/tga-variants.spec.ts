import { test, expect } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

function tga(imageType: number, depth: number, descriptor: number, body: number[], map?: { first: number, depth: number, bytes: number[] }): Buffer {
  const header = Buffer.alloc(18);
  header[1] = map ? 1 : 0;
  header[2] = imageType;
  if (map) {
    header.writeUInt16LE(map.first, 3);
    header.writeUInt16LE(map.bytes.length / Math.ceil(map.depth / 8), 5);
    header[7] = map.depth;
  }
  header.writeUInt16LE(2, 12);
  header.writeUInt16LE(1, 14);
  header[16] = depth;
  header[17] = descriptor;
  return Buffer.concat([header, Buffer.from(map?.bytes ?? []), Buffer.from(body)]);
}

async function pixels(page: import('@playwright/test').Page, buffer: Buffer) {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'variant.tga', mimeType: 'image/x-tga', buffer });
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  const values = [];
  for (const x of [0, 1]) { values.push((await automation(page, 'pixel', { x, y: 0 })).values.slice(0, 3)); }
  expect(problems).toEqual([]);
  return values;
}

test('16-bit TGA colour expands all three 5-bit channels', async ({ page }) => {
  // (31, 16, 1) and (0, 0, 31), top-left origin.
  const first = (31 << 10) | (16 << 5) | 1;
  const second = 31;
  const body = [first & 255, first >> 8, second & 255, second >> 8];
  expect(await pixels(page, tga(2, 16, 0x20, body))).toEqual([[255, 131, 8], [0, 0, 255]]);
});

test('an RLE colour-mapped TGA uses its 16-bit map and first entry', async ({ page }) => {
  // Map entries 4 and 5 are red and green; a run of two pixels of index 5.
  const red = 31 << 10, green = 31 << 5;
  const map = { first: 4, depth: 16, bytes: [red & 255, red >> 8, green & 255, green >> 8] };
  expect(await pixels(page, tga(9, 8, 0x20, [0x81, 5], map))).toEqual([[0, 255, 0], [0, 255, 0]]);
});
