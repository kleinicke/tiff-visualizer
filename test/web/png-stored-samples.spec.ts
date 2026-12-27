import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

// An 8-bit PNG with a gAMA (or cHRM/iCCP) chunk is colour-managed by the
// browser's decoder: with gAMA 1.0 the stored values 0, 1, 2, 3 read back as
// 0, 13, 22, 28. Pixel values, statistics and exports must be what the file
// stores, so such files are decoded from their samples.
test('an 8-bit PNG with gAMA reports its stored samples', async ({ page }) => {
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, 'test-samples/gray8_gama1.png');
  expect(inspect).toMatchObject({ width: 16, height: 16, channels: 1, typeMax: 255 });
  const region = await automation(page, 'region', { x: 0, y: 0, width: 4, height: 1 });
  expect(region.rows[0]).toMatchObject({ min: 0, max: 3, mean: 1.5 });
});

// Canvas readback is premultiplied: under partial alpha it rounds colour, a
// stored (81, 73, 142, α 175) reading back as (82, 73, 141), and a fully
// transparent tRNS key colour reads back as black.
test('an 8-bit PNG with alpha reports its stored colour', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/png_rgba8_partial_alpha.png');
  expect((await automation(page, 'pixel', { x: 0, y: 0 })).values).toEqual([81, 73, 142, 175]);
  expect((await automation(page, 'pixel', { x: 1, y: 0 })).values).toEqual([61, 77, 133, 240]);
  expect((await automation(page, 'pixel', { x: 2, y: 0 })).values).toEqual([48, 47, 209, 25]);
});

// WebP, BMP and ICO go through the browser too: a lossless WebP, a 32-bit
// BMP and an icon's PNG entry store exact samples.
for (const file of ['webp_rgba8_partial_alpha.webp', 'bmp_rgba32_partial_alpha.bmp', 'ico_rgba8_partial_alpha.ico']) {
  test(`${file} reports its stored colour under partial alpha`, async ({ page }) => {
    await captureViewerMessages(page);
    await openInViewer(page, `test-samples/${file}`);
    expect((await automation(page, 'pixel', { x: 0, y: 0 })).values).toEqual([81, 73, 142, 175]);
    expect((await automation(page, 'pixel', { x: 1, y: 0 })).values).toEqual([61, 77, 133, 240]);
    expect((await automation(page, 'pixel', { x: 2, y: 0 })).values).toEqual([48, 47, 209, 25]);
  });
}

test('a transparent tRNS key keeps its stored colour', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/png_rgb8_trns_key.png');
  expect((await automation(page, 'pixel', { x: 0, y: 0 })).values).toEqual([10, 20, 30, 0]);
});

// The browser decodes 8-bit PNG and JPEG to RGBA, which made a grey PNG
// report four channels (75, 75, 75, 255) while the same image at 16 bits
// reported one. Automation and the Python/MCP session report the layout the
// file stores.
for (const [file, channels, first, last] of [
  ['test-samples/png_gray8_plain.png', 1, [0], [253]],
  ['test-samples/png_gray_alpha8.png', 2, [0, 255], [253, 4]],
  ['test-samples/png_palette8_opaque.png', 3, [10, 20, 30], [40, 50, 60]],
  ['test-samples/png_u8_rgb.png', 3, null, null],
  // Targa and the browser formats expand to RGBA the same way.
  ['test-samples/tga_gray8.tga', 1, [3], [139]],
  ['test-samples/tga_rgb24_rle.tga', 3, [3, 252, 21], [139, 116, 205]],
  ['test-samples/e2e/pattern_rgba.tga', 4, null, null],
  ['test-samples/e2e/pattern.bmp', 3, [255, 255, 255], null],
] as const) {
  test(`${file.split('/').pop()} reports the ${channels} channels it stores`, async ({ page }) => {
    await captureViewerMessages(page);
    const { inspect } = await openInViewer(page, file);
    expect(inspect.channels).toBe(channels);
    const corner = (await automation(page, 'pixel', { x: 0, y: 0 })).values;
    expect(corner).toHaveLength(channels);
    if (first) expect(corner).toEqual(first);
    if (last) expect((await automation(page, 'pixel', { x: 3, y: 1 })).values).toEqual(last);
  });
}

// A grey or RGB tRNS key names one stored value as transparent. The browser
// honours it; the exact 16-bit decoder now does too, as an alpha channel.
for (const [ctype, key, keyed, other] of [
  [0, [0x12, 0x34], [0x1234, 0], [0x1235, 65535]],
  [2, [0, 7, 0x80, 0, 0xff, 0xff], [7, 0x8000, 65535, 0], [7, 0x8001, 65535, 65535]],
] as const) {
  test(`a 16-bit ${ctype === 0 ? 'grey' : 'RGB'} tRNS key becomes alpha`, async ({ page }) => {
    const { encodePng } = require('../lib/png-fixture.js');
    const pixels = [keyed.slice(0, -1), other.slice(0, -1)];
    const buffer = Buffer.from(
      encodePng({
        width: 2, height: 1, ctype, depth: 16, trns: Buffer.from(key),
        sample: (x: number, _y: number, c: number) => pixels[x][c],
      })
    );
    await captureViewerMessages(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('#web-file-input').setInputFiles({ name: 'keyed16.png', mimeType: 'image/png', buffer });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
    const inspect = await automation(page, 'inspect');
    expect(inspect).toMatchObject({ channels: keyed.length, typeMax: 65535 });
    expect((await automation(page, 'pixel', { x: 0, y: 0 })).values).toEqual(keyed);
    expect((await automation(page, 'pixel', { x: 1, y: 0 })).values).toEqual(other);
  });
}
