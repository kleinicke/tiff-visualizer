import { expect, test, type Page } from '@playwright/test';

import { automation, captureViewerMessages } from './viewer-automation';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { encodePng, withChunks } = require('../lib/png-fixture.js');

type Sample = (x: number, y: number, channel: number) => number;
type Chunk = [string, number[]];

const u32 = (...values: number[]) => values.flatMap(v => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
const SRGB_PRIMARIES = u32(31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000);
const P3_PRIMARIES = u32(31270, 32900, 68000, 32000, 26500, 69000, 15000, 6000);

async function open(page: Page, buffer: Buffer, name = 'image.png') {
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'image/png', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)(ready|error)(\s|$)/, { timeout: 20_000 });
}

const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;

// Every colour chunk combination must report the stored samples, whichever
// decoder read them. `exact` says whether Chromium would convert the file, so
// that a file it leaves alone keeps the quick path.
const COLOR_CASES: [string, Chunk[], boolean][] = [
  ['sRGB over gAMA and cHRM', [['sRGB', [0]], ['gAMA', u32(100000)], ['cHRM', P3_PRIMARIES]], false],
  ['a neutral gAMA', [['gAMA', u32(45455)]], false],
  ['a linear gAMA', [['gAMA', u32(100000)]], true],
  ['a neutral gAMA with cHRM', [['gAMA', u32(45455)], ['cHRM', SRGB_PRIMARIES]], true],
  ['cHRM alone', [['cHRM', P3_PRIMARIES]], false],
  ['an sRGB cICP over gAMA', [['cICP', [1, 13, 0, 1]], ['gAMA', u32(100000)]], false],
  ['a Display P3 cICP', [['cICP', [12, 13, 0, 1]]], true],
  ['a PQ cICP', [['cICP', [9, 16, 0, 1]]], true],
];
for (const [name, chunks, exact] of COLOR_CASES) {
  test(`${name}: an 8-bit PNG reports its stored samples`, async ({ page }) => {
    const sample: Sample = (x, y, c) => (c === y % 3 ? x : x * 7 + c * 50) & 255;
    const plain = Buffer.from(encodePng({ width: 256, height: 401, ctype: 2, depth: 8, sample }));
    await captureViewerMessages(page);
    await page.goto('/');
    await open(page, withChunks(plain, chunks));
    // The quick path keeps the browser's own image on screen.
    await expect(page.locator('img.scale-to-fit:visible')).toHaveCount(exact ? 0 : 1);
    for (const [x, y] of [[0, 0], [1, 1], [100, 2], [200, 0], [255, 400]]) {
      expect(await pixel(page, x, y)).toEqual([0, 1, 2].map(c => sample(x, y, c)));
    }
  });
}

test('an 8-bit palette PNG with gAMA keeps its three channels', async ({ page }) => {
  const png = Buffer.from(encodePng({
    width: 9, height: 5, ctype: 3, depth: 8, palette: Buffer.from([10, 20, 30, 40, 50, 60]), sample: (x: number) => x & 1,
  }));
  await captureViewerMessages(page);
  await page.goto('/');
  await open(page, withChunks(png, [['gAMA', u32(100000)]]));
  expect((await automation(page, 'inspect')).channels).toBe(3);
  expect(await pixel(page, 0, 0)).toEqual([10, 20, 30]);
  expect(await pixel(page, 1, 0)).toEqual([40, 50, 60]);
});

/** The stored pixel that Exif `orientation` shows at (x, y) of a w x h image. */
function storedAt(orientation: number, x: number, y: number, w: number, h: number): [number, number] {
  const at: Record<number, [number, number]> = {
    1: [x, y], 2: [w - 1 - x, y], 3: [w - 1 - x, h - 1 - y], 4: [x, h - 1 - y],
    5: [y, x], 6: [y, h - 1 - x], 7: [w - 1 - y, h - 1 - x], 8: [w - 1 - y, x],
  };
  return at[orientation];
}

// Browsers turn a PNG by its eXIf orientation. A colour type and depth that
// Rust decodes, and an alpha channel read without premultiplication, have to
// follow, or the picture and its values belong to different pixels.
for (const [name, ctype, depth, chunks] of [
  ['16-bit grey', 0, 16, []], ['8-bit RGB with gAMA', 2, 8, [['gAMA', u32(100000)]]], ['8-bit RGBA', 6, 8, []], ['8-bit RGB', 2, 8, []],
] as [string, number, number, Chunk[]][]) {
  test(`${name} PNG is turned by every Exif orientation`, async ({ page }) => {
    const [w, h] = [7, 5];
    const sample: Sample = (x, y, c) => (c === 3 ? 200 : 1 + x + y * w + c * 60) * (depth === 16 ? 300 : 1);
    const channels = ({ 0: 1, 2: 3, 6: 4 } as Record<number, number>)[ctype];
    await captureViewerMessages(page);
    await page.goto('/');
    for (let orientation = 1; orientation <= 8; orientation++) {
      const exif = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
      const png = withChunks(Buffer.from(encodePng({ width: w, height: h, ctype, depth, sample })), [...chunks, ['eXIf', exif]]);
      await open(page, png, `turned${orientation}.png`);
      const swap = orientation >= 5;
      expect(await automation(page, 'inspect'), `orientation ${orientation}`).toMatchObject({ width: swap ? h : w, height: swap ? w : h });
      const [sx, sy] = storedAt(orientation, 1, 2, w, h);
      expect(await pixel(page, 1, 2), `orientation ${orientation}`).toEqual(Array.from({ length: channels }, (_, c) => sample(sx, sy, c)));
    }
  });
}

test('damaged PNGs show their complete pixels or an error, never a frozen page', async ({ page }) => {
  const sample: Sample = (x, y) => (x * 257 + y * 999) & 65535;
  const png = Buffer.from(encodePng({ width: 64, height: 48, ctype: 0, depth: 16, sample }));
  const at = (kind: string) => png.indexOf(kind) - 4;
  const patched = (offset: number, value: number, source = png) => { const out = Buffer.from(source); out[offset] = value; return out; };
  const text = withChunks(png, [['tEXt', [...Buffer.from('Comment\0hello world, this is a comment')]]]);
  await captureViewerMessages(page);
  await page.goto('/');
  for (const [name, buffer] of [
    ['no end marker', png.subarray(0, at('IEND'))],
    ['no last checksum', png.subarray(0, at('IEND') - 4)],
    // The compressed stream says where it ends.
    ['wrong image length', patched(at('IDAT'), 0x7f)],
    ['wrong image checksum', patched(at('IEND') - 1, png[at('IEND') - 1] ^ 1)],
  ] as const) {
    await open(page, buffer, `${name}.png`);
    await expect(page.locator('body'), name).toHaveClass(/ready/);
    expect(await pixel(page, 13, 40), name).toEqual([sample(13, 40, 0)]);
    expect((await automation(page, 'inspect')).typeMax, name).toBe(65535);
  }
  for (const [name, buffer] of [
    ['cut in the pixels', png.subarray(0, at('IDAT') + 60)],
    ['cut in a text chunk', text.subarray(0, 33 + 20)],
    ['wrong text length', patched(33, 0x7f, text)],
  ] as const) {
    await open(page, buffer, `${name}.png`);
    await expect(page.locator('body'), name).toHaveClass(/error/, { timeout: 5000 });
  }
  await open(page, png, 'good.png');
  await expect.poll(() => pixel(page, 3, 4).catch(() => null)).toEqual([sample(3, 4, 0)]);
});

test('a 16-bit PNG named .jpg keeps its samples', async ({ page }) => {
  const png = Buffer.from(encodePng({ width: 9, height: 5, ctype: 0, depth: 16, sample: (x: number, y: number) => 1000 * y + x }));
  await captureViewerMessages(page);
  await page.goto('/');
  await open(page, png, 'really-a-png.jpg');
  expect((await automation(page, 'inspect')).typeMax).toBe(65535);
  expect(await pixel(page, 3, 4)).toEqual([4003]);
});
