import { test, expect } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** An uncompressed 8-bit TIFF wider than a canvas side (32767), so it opens as a pyramid preview. */
function wideTiff(width: number, height: number): Buffer {
  const pixels = Buffer.alloc(width * height);
  for (let i = 0; i < pixels.length; i++) pixels[i] = i % 251;
  const tags: [number, number, number][] = [
    [256, 4, width], [257, 4, height], [258, 3, 8], [259, 3, 1], [262, 3, 1],
    [273, 4, 0], [277, 3, 1], [278, 4, height], [279, 4, pixels.length],
  ];
  const head = Buffer.alloc(8 + 2 + tags.length * 12 + 4);
  tags[5][2] = head.length;
  head.write('II');
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, type, value], i) => {
    const at = 10 + i * 12;
    head.writeUInt16LE(tag, at);
    head.writeUInt16LE(type, at + 2);
    head.writeUInt32LE(1, at + 4);
    if (type === 3) head.writeUInt16LE(value, at + 8); else head.writeUInt32LE(value, at + 8);
  });
  return Buffer.concat([head, pixels]);
}

// The automation capture drew the pyramid scene's container element, which
// drawImage refuses, so a line-scan image could not be captured at all.
test('an image wider than a canvas can be captured', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({ name: 'line-scan.tif', mimeType: 'image/tiff', buffer: wideTiff(40000, 2) });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const capture = await automation(page, 'capture');
  expect(capture.width).toBeGreaterThan(1000);
  expect(capture.height).toBeGreaterThanOrEqual(1);
  expect(capture.png.length).toBeGreaterThan(0);
  expect(problems).toEqual([]);
});
