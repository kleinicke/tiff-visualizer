import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

const SIZE = 64;

/** Samples from 1 up that do not compress, so that a cut takes rows away. */
function noise(length: number): Buffer {
  let state = 1;
  return Buffer.from(Array.from({ length }, () => { state = (state * 48271) % 2147483647; return 1 + state % 255; }));
}

function png(colorType: 0 | 2 | 3, depth: 8 | 16, key = false): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIZE, 0);
  header.writeUInt32BE(SIZE, 4);
  header.set([depth, colorType], 8);
  const line = SIZE * (colorType === 2 ? 3 : 1) * depth / 8;
  const samples = noise(line * SIZE);
  const rows = Buffer.concat(Array.from({ length: SIZE }, (_, y) => Buffer.concat([Buffer.from([0]), samples.subarray(y * line, (y + 1) * line)])));
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header),
    ...(colorType === 3 ? [chunk('PLTE', noise(768))] : []), ...(key ? [chunk('tRNS', Buffer.from([0, 5]))] : []),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function tga(descriptor: number): Buffer {
  const header = Buffer.alloc(18);
  header[2] = 2;
  header.writeUInt16LE(SIZE, 12);
  header.writeUInt16LE(SIZE, 14);
  header.set([24, descriptor], 16);
  return Buffer.concat([header, noise(SIZE * SIZE * 3)]);
}

function bmp(bits: 24 | 32): Buffer {
  const pixels = noise(SIZE * SIZE * bits / 8);
  const header = Buffer.alloc(54);
  header.write('BM');
  header.writeUInt32LE(54 + pixels.length, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(SIZE, 18);
  header.writeInt32LE(SIZE, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(bits, 28);
  return Buffer.concat([header, pixels]);
}

/**
 * A file cut short shows the part that is there, says how much that is, and
 * leaves the missing part out of the image's range.
 */
const CASES: { file: string; bytes?: Buffer; keep: number; unit: string; bottomUp?: boolean; zeros?: boolean }[] = [
  // 63 blocks of 16 rows: the chunks of the second half are missing.
  { file: 'test-samples/exr_zip_pool_f32.exr', keep: 0.5, unit: 'rows' },
  { file: 'test-samples/exr_pool_tiled.exr', keep: 0.6, unit: 'tiles' },
  { file: 'test-samples/hdr_pool_rgb.hdr', keep: 0.5, unit: 'rows' },
  // PFM stores its bottom row first.
  { file: 'test-samples/pfm_color.pfm', keep: 0.5, unit: 'rows', bottomUp: true },
  { file: 'test-samples/test.pgm', keep: 0.8, unit: 'rows', zeros: true },
  { file: 'test-samples/rgba.pam', keep: 0.7, unit: 'rows', zeros: true },
  // One uncompressed strip, 40 strips for the worker pool, and tiles.
  { file: 'test-samples/pred_ref_u16.tif', keep: 0.7, unit: 'rows', zeros: true },
  { file: 'test-samples/strip_pool_rgb8.tif', keep: 0.6, unit: 'rows', zeros: true },
  { file: 'test-samples/strip_pool_rgbf32.tif', keep: 0.6, unit: 'rows' },
  { file: 'test-samples/zstd_tiled_f32.tif', keep: 0.6, unit: 'tiles' },
  // 8 bits, which the browser would decode; 16 bits; a palette; with a tRNS key.
  { file: 'gray8.png', bytes: png(0, 8), keep: 0.6, unit: 'rows', zeros: true },
  { file: 'rgb16.png', bytes: png(2, 16), keep: 0.6, unit: 'rows', zeros: true },
  { file: 'palette.png', bytes: png(3, 8), keep: 0.6, unit: 'rows', zeros: true },
  { file: 'keyed16.png', bytes: png(0, 16, true), keep: 0.6, unit: 'rows', zeros: true },
  // A Targa stores its bottom row first, or its top row with this flag.
  { file: 'bottom.tga', bytes: tga(0), keep: 0.6, unit: 'rows', bottomUp: true, zeros: true },
  { file: 'top.tga', bytes: tga(0x20), keep: 0.6, unit: 'rows', zeros: true },
  { file: 'rgb24.bmp', bytes: bmp(24), keep: 0.6, unit: 'rows', bottomUp: true, zeros: true },
  { file: 'rgb32.bmp', bytes: bmp(32), keep: 0.6, unit: 'rows', bottomUp: true, zeros: true },
];

for (const { file, bytes: generated, keep, unit, bottomUp, zeros } of CASES) {
  test(`${path.basename(file)} cut to ${keep * 100}% shows its readable part`, async ({ page }) => {
    test.setTimeout(60_000);
    const problems = collectProblems(page);
    await captureViewerMessages(page);
    await page.addInitScript(() => {
      (window as any).__notices = [];
      window.addEventListener('__testViewerMessage', event => {
        const message = (event as CustomEvent).detail;
        if (message.type === 'showMessage') (window as any).__notices.push(message);
      });
    });
    await page.goto('/');
    const bytes = generated ?? fs.readFileSync(file);
    await page.locator('#web-file-input').setInputFiles({
      name: path.basename(file), mimeType: 'application/octet-stream', buffer: bytes.subarray(0, Math.floor(bytes.length * keep)),
    });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
    const { width, height, incomplete } = await automation(page, 'inspect');
    expect(incomplete.unit).toBe(unit);
    expect(incomplete.present).toBeLessThan(incomplete.total);
    const row = async (y: number) => (await automation(page, 'region', { x: 0, y, width, height: 1 })).rows[0];
    const [present, missing] = bottomUp ? [height - 1, 0] : [0, height - 1];
    expect(Number.isFinite((await row(present)).mean)).toBe(true);
    // Integer formats have no value for "nothing here"; their missing rows are 0.
    if (zeros) { expect((await row(missing)).max).toBe(0); }
    else { expect((await row(missing)).count ?? 0).toBe(0); }
    const notices = await page.evaluate(() => (window as any).__notices);
    expect(notices).toHaveLength(1);
    expect(notices[0].level).toBe('warning');
    expect(notices[0].message).toMatch(new RegExp(`^Only [\\d,]+ of [\\d,]+ ${unit} could be read\\. The file may be cut off or still being written`));
    expect(problems).toEqual([]);
  });
}

for (const [name, bytes, fields] of [
  ['cut.tga', tga(0).subarray(0, 18 + SIZE * 3 * 20), ['TGA (24-bit)', '64 x 64', 'Only 20 of 64 rows could be read']],
  ['cut.bmp', bmp(24).subarray(0, 54 + SIZE * 3 * 20), ['BMP', '64 x 64', 'Only 20 of 64 rows could be read']],
  ['cut.png', png(2, 16).subarray(0, 4000), ['PNG', '64 x 64', 'rows could be read']],
  ['whole.webp', fs.readFileSync('test-samples/webp_exif_rotate90.webp'), ['WebP', 'Dimensions', 'Coding', 'Orientation']],
  ['deep.avif', fs.readFileSync('test-samples/avif_rgb10.avif'), ['AVIF (10-bit)', 'Bits per sample in the file']],
  ['photo.avif', fs.readFileSync('test-samples/avif_exif_icc.avif'), ['AVIF (8-bit)', 'sRGB', 'Camera Co', 'Model 7']],
  ['pattern.bmp', fs.readFileSync('test-samples/e2e/pattern.bmp'), ['BMP', 'BITMAPINFOHEADER']],
  ['pattern.ico', fs.readFileSync('test-samples/e2e/pattern.ico'), ['ICO', 'Pictures']],
  ['pattern.tga', fs.readFileSync('test-samples/tga_rgb24_rle.tga'), ['TGA', 'True color, run lengths']],
] as [string, Buffer, string[]][]) {
  test(`the Metadata panel describes ${name}`, async ({ page }) => {
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: bytes });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
    await page.evaluate(() => window.postMessage({ type: 'toggleMetadata' }, location.origin));
    for (const field of fields) { await expect(page.locator('.metadata-panel, #metadata-panel').first()).toContainText(field); }
  });
}
