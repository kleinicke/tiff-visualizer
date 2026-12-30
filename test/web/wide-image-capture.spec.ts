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

test('a TIFF wider than a texture redraws through the last partial band', async ({ page }) => {
  const width = 16411, height = 1051;
  const problems = collectProblems(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({
    name: 'wide.tif', mimeType: 'image/tiff', buffer: wideTiff(width, height),
  });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });

  // Read the rightmost pixel of every row. Each row starts at a different
  // position in the ramp, including the last row of the shortened band.
  const canvas = page.locator('body > canvas:not(.measure-overlay)');
  for (const [min, max] of [[0, 255], [39, 200]]) {
    await page.evaluate(({ min, max }) => window.postMessage({
      type: 'updateSettings',
      settings: { gpuAcceleration: false, normalization: { min, max, autoNormalize: false, gammaMode: false } },
    }, window.origin), { min, max });
    const expected = Array.from({ length: height }, (_, y) => {
      const sample = ((y + 1) * width - 1) % 251;
      return Math.round((Math.min(max, Math.max(min, sample)) - min) * 255 / (max - min));
    });
    await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => {
      const ctx = element.getContext('2d');
      if (!ctx) { return []; }
      const column = ctx.getImageData(element.width - 1, 0, 1, element.height).data;
      return Array.from(column.filter((_, i) => i % 4 === 0));
    })).toEqual(expected);
  }
  expect(problems).toEqual([]);
});
