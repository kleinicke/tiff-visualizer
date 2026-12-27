import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { automation, captureViewerMessages } from './viewer-automation';

/**
 * Damaged headers that declare enormous or empty rasters over a few bytes of
 * data must fail quickly with a message, without reserving gigabytes (a
 * 60000 x 60000 TIFF once left 3.7 GB allocated by the geotiff.js fallback),
 * and the next file must open normally.
 */
const directory = path.join(os.tmpdir(), `tiff-damaged-headers-${process.pid}`);

/** A little-endian baseline TIFF with one strip holding `data`. */
function tiff(width: number, height: number, options: { compression?: number; rows?: number; data?: Buffer } = {}): Buffer {
  const data = options.data ?? Buffer.alloc(64);
  const entries: [number, number, number][] = [
    [256, 4, width], [257, 4, height], [258, 3, 16], [259, 3, options.compression ?? 1], [262, 3, 1],
    [273, 4, 0], [277, 3, 1], [278, 4, options.rows ?? height], [279, 4, data.length],
  ];
  const dataOffset = 8 + 2 + entries.length * 12 + 4;
  const ifd = Buffer.alloc(2 + entries.length * 12 + 4);
  ifd.writeUInt16LE(entries.length, 0);
  entries.forEach(([tag, type, value], i) => {
    const at = 2 + i * 12;
    ifd.writeUInt16LE(tag, at);
    ifd.writeUInt16LE(type, at + 2);
    ifd.writeUInt32LE(1, at + 4);
    if (type === 3) ifd.writeUInt16LE(tag === 273 ? dataOffset : value, at + 8);
    else ifd.writeUInt32LE(tag === 273 ? dataOffset : value, at + 8);
  });
  return Buffer.concat([Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]), ifd, data]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([length, body, crc]);
}

const FILES: Record<string, Buffer> = {
  'huge-raw.tif': tiff(60000, 60000),
  'huge-deflate.tif': tiff(60000, 60000, { compression: 8, data: zlib.deflateSync(Buffer.alloc(1 << 20)) }),
  'zero-width.tif': tiff(0, 10),
  'zero-rows-per-strip.tif': tiff(10, 10, { rows: 0 }),
  'huge.png': Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', Buffer.from([0, 0, 0xc3, 0x50, 0, 0, 0xc3, 0x50, 16, 6, 0, 0, 0])),
    pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(8 << 20), { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]),
  'huge.pfm': Buffer.concat([Buffer.from('Pf\n100000 100000\n-1.0\n'), Buffer.alloc(64)]),
  'huge.pgm': Buffer.concat([Buffer.from('P5\n70000 70000\n65535\n'), Buffer.alloc(64)]),
  'huge.hdr': Buffer.concat([Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 90000 +X 90000\n'), Buffer.alloc(64)]),
  'huge.npy': (() => {
    const header = "{'descr': '<f8', 'fortran_order': False, 'shape': (200000, 200000), }".padEnd(117) + '\n';
    const length = Buffer.alloc(2);
    length.writeUInt16LE(header.length);
    return Buffer.concat([Buffer.from([0x93]), Buffer.from('NUMPY\x01\x00', 'latin1'), length, Buffer.from(header), Buffer.alloc(64)]);
  })(),
};

test.beforeAll(() => {
  fs.mkdirSync(directory, { recursive: true });
  for (const [name, bytes] of Object.entries(FILES)) fs.writeFileSync(path.join(directory, name), bytes);
});
test.afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

for (const name of Object.keys(FILES)) {
  test(`${name} fails cleanly without reserving its declared size`, async ({ page }) => {
    await captureViewerMessages(page);
    let crashed = false;
    page.on('crash', () => { crashed = true; });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('#web-file-input').setInputFiles(path.join(directory, name));
    await expect(page.locator('body')).toHaveClass(/(^|\s)error(\s|$)/, { timeout: 30_000 });
    await expect(page.locator('.image-load-error')).not.toBeEmpty();
    expect(crashed).toBe(false);

    await page.locator('#web-file-input').setInputFiles('test-samples/png_u16_gray.png');
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 20_000 });
    expect((await automation(page, 'inspect')).typeMax).toBe(65535);
    const heapMB = await page.evaluate(() => ((performance as any).memory?.usedJSHeapSize ?? 0) / 1e6);
    expect(heapMB, 'JavaScript heap after the damaged file').toBeLessThan(512);
  });
}
