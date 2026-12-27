import { test, expect } from '@playwright/test';
import { closeSync, ftruncateSync, openSync, writeSync } from 'node:fs';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

const WIDTH = 40_000, HEIGHT = 30_000, TILE = 256, CHANNELS = 3, GIGABYTE = 2 ** 30;
const REDUCTIONS = [1, 4, 16, 64];
/** The stored tile, at the centre of the image and in tiles of it; no other was ever written. */
const STORED = { column: 78, row: 58 };

/** The sample at a pixel of the stored tile. */
const sample = (channel: number, x: number, y: number) => 1000 * (channel + 1) + (x % TILE) + 2 * (y % TILE);

/**
 * A 3 GB OME-TIFF as microscopes write them: BigTIFF, one 1.2 gigapixel page
 * for each channel, and the smaller levels of each page as its SubIFDs. The
 * file is sparse on disk and its samples stand near its end.
 */
function writePyramid(file: string): void {
  const fd = openSync(file, 'w');
  ftruncateSync(fd, 3 * GIGABYTE);
  let end = 16;
  const put = (bytes: Buffer, at?: number) => {
    const offset = at ?? end;
    writeSync(fd, bytes, 0, bytes.length, offset);
    if (at === undefined) { end += bytes.length + (bytes.length & 1); }
    return offset;
  };
  const ome = Buffer.from('<?xml version="1.0"?><OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06"><Image ID="Image:0"><Pixels ID="Pixels:0" '
    + `DimensionOrder="XYCZT" Type="uint16" SizeX="${WIDTH}" SizeY="${HEIGHT}" SizeC="${CHANNELS}" SizeZ="1" SizeT="1">`
    + Array.from({ length: CHANNELS }, (_, c) => `<Channel ID="Channel:0:${c}" Name="Dye ${c + 1}" SamplesPerPixel="1"/>`).join('')
    + '<TiffData/></Pixels></Image></OME>\0');
  let data = 3 * GIGABYTE - 64 * 1024 * 1024;
  const directory = (channel: number, reduction: number, subIfds: number[], next: number) => {
    const width = Math.ceil(WIDTH / reduction), height = Math.ceil(HEIGHT / reduction);
    const across = Math.ceil(width / TILE), tiles = across * Math.ceil(height / TILE);
    const offsets = Buffer.alloc(tiles * 8), counts = Buffer.alloc(tiles * 8);
    const pixels = Buffer.alloc(TILE * TILE * 2);
    const column = STORED.column / reduction | 0, row = STORED.row / reduction | 0;
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const fullX = (column * TILE + x) * reduction, fullY = (row * TILE + y) * reduction;
      const stored = Math.floor(fullX / TILE) === STORED.column && Math.floor(fullY / TILE) === STORED.row;
      if (stored) { pixels.writeUInt16LE(sample(channel, fullX, fullY), (y * TILE + x) * 2); }
    }
    offsets.writeBigUInt64LE(BigInt(put(pixels, data)), (row * across + column) * 8);
    counts.writeBigUInt64LE(BigInt(pixels.length), (row * across + column) * 8);
    data += 1024 * 1024;
    const inline = (values: number[]) => { const b = Buffer.alloc(values.length * 8); values.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), i * 8)); return b; };
    const tags: [number, number, number, number | Buffer][] = [
      [254, 4, 1, reduction > 1 ? 1 : 0], [256, 4, 1, width], [257, 4, 1, height], [258, 3, 1, 16], [259, 3, 1, 1], [262, 3, 1, 1],
      ...(reduction === 1 && channel === 0 ? [[270, 2, ome.length, ome] as [number, number, number, Buffer]] : []),
      [277, 3, 1, 1], [322, 4, 1, TILE], [323, 4, 1, TILE], [324, 16, tiles, offsets], [325, 16, tiles, counts],
      ...(subIfds.length ? [[330, 16, subIfds.length, inline(subIfds)] as [number, number, number, Buffer]] : []),
      [339, 3, 1, 1],
    ];
    const ifd = Buffer.alloc(8 + tags.length * 20 + 8);
    ifd.writeBigUInt64LE(BigInt(tags.length), 0);
    tags.forEach(([tag, type, count, value], i) => {
      const at = 8 + i * 20;
      ifd.writeUInt16LE(tag, at); ifd.writeUInt16LE(type, at + 2); ifd.writeBigUInt64LE(BigInt(count), at + 4);
      if (typeof value === 'number') { ifd.writeUInt32LE(value, at + 12); }
      else if (value.length <= 8) { value.copy(ifd, at + 12); }
      else { ifd.writeBigUInt64LE(BigInt(put(value)), at + 12); }
    });
    ifd.writeBigUInt64LE(BigInt(next), 8 + tags.length * 20);
    return put(ifd);
  };
  let next = 0;
  for (let channel = CHANNELS - 1; channel >= 0; channel--) {
    const levels = REDUCTIONS.slice(1).map(reduction => directory(channel, reduction, [], 0));
    next = directory(channel, 1, levels, next);
  }
  const header = Buffer.alloc(16);
  header.write('II'); header.writeUInt16LE(43, 2); header.writeUInt16LE(8, 4); header.writeBigUInt64LE(BigInt(next), 8);
  put(header, 0);
  closeSync(fd);
}

test('a 3 GB pyramid with a channel on each page is read in parts', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const file = testInfo.outputPath('channels.ome.tif');
  writePyramid(file);
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await page.addInitScript(() => {
    (window as any).__bytes = 0;
    const slice = Blob.prototype.slice;
    Blob.prototype.slice = function (start?: number, end?: number, type?: string) {
      if (this instanceof File) { (window as any).__bytes += (end ?? this.size) - (start ?? 0); }
      return slice.call(this, start, end, type);
    };
    for (const method of ['arrayBuffer', 'stream'] as const) {
      const original = (Blob.prototype as any)[method];
      (Blob.prototype as any)[method] = function (this: Blob) {
        if (this instanceof File) { (window as any).__bytes += this.size; }
        return original.call(this);
      };
    }
  });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(file);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  // Every channel opens at a level for the window, never at 1.2 gigapixels.
  const x = STORED.column * TILE + 96, y = STORED.row * TILE + 32;
  for (let channel = 0; channel < CHANNELS; channel++) {
    if (channel) { await page.keyboard.press('BracketRight'); }
    await expect.poll(async () => (await automation(page, 'pixel', { x: x / 16, y: y / 16 })).values, { timeout: 15_000 })
      .toEqual([sample(channel, x, y)]);
    expect(await automation(page, 'inspect')).toMatchObject({ width: WIDTH / 16, height: HEIGHT / 16 });
  }
  // Zooming in reads the tiles of the full image under the window.
  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, '*'));
  await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1', { timeout: 15_000 });
  const { width, height } = page.viewportSize()!;
  await expect.poll(async () => {
    await page.mouse.move(width / 2 + 3, height / 2);
    await page.mouse.move(width / 2, height / 2);
    const [, column, row, value] = /(\d+)x(\d+)\s+(\d+)/.exec(await page.locator('#web-status-size').innerText()) ?? [];
    return Number(value) > 0 && Number(value) === sample(CHANNELS - 1, Number(column), Number(row));
  }, { timeout: 15_000 }).toBe(true);
  expect(await page.evaluate(() => (window as any).__bytes)).toBeLessThan(16 * 1024 * 1024);
  expect(problems).toEqual([]);
});
