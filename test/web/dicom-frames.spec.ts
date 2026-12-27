import { writeFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';

/**
 * Enhanced multi-frame DICOM says in its functional groups what each stored
 * frame is. Slices are browsed by position and segments by name, whatever
 * order the file stores them in.
 */

function element(tag: number, vr: string, value: Buffer): Buffer {
  const long = ['OB', 'OW', 'SQ'].includes(vr);
  const head = Buffer.alloc(long ? 12 : 8);
  head.writeUInt16LE(tag >>> 16, 0);
  head.writeUInt16LE(tag & 0xffff, 2);
  head.write(vr, 4, 'latin1');
  if (long) { head.writeUInt32LE(value.length, 8); } else { head.writeUInt16LE(value.length, 6); }
  return Buffer.concat([head, value]);
}
function item(...content: Buffer[]): Buffer {
  const head = Buffer.from([0xfe, 0xff, 0x00, 0xe0, 0, 0, 0, 0]);
  head.writeUInt32LE(Buffer.concat(content).length, 4);
  return Buffer.concat([head, ...content]);
}
const text = (value: string) => Buffer.from(value.length % 2 ? `${value} ` : value, 'latin1');
const us = (value: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };

/** Each frame is filled with its `value`. */
function enhanced(frames: { z: number; value: number; segment?: number }[], segments: string[] = []): Buffer {
  const groups = frames.map(({ z, segment }) => item(
    element(0x00209113, 'SQ', item(element(0x00200032, 'DS', text(`0\\0\\${z}`)))),
    ...(segment ? [element(0x0062000a, 'SQ', item(element(0x0062000b, 'US', us(segment))))] : []),
  ));
  const axial = element(0x00209116, 'SQ', item(element(0x00200037, 'DS', text('1\\0\\0\\0\\1\\0'))));
  const names = segments.map((name, index) => item(element(0x00620004, 'US', us(index + 1)), element(0x00620005, 'LO', text(name))));
  return Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM', 'latin1'),
    element(0x00020010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0', 'latin1')),
    element(0x00280002, 'US', us(1)),
    element(0x00280004, 'CS', text('MONOCHROME2')),
    element(0x00280008, 'IS', text(String(frames.length))),
    element(0x00280010, 'US', us(16)),
    element(0x00280011, 'US', us(16)),
    element(0x00280100, 'US', us(16)),
    element(0x00280101, 'US', us(16)),
    element(0x00280102, 'US', us(15)),
    element(0x00280103, 'US', us(0)),
    ...(names.length ? [element(0x00620002, 'SQ', Buffer.concat(names))] : []),
    element(0x52009229, 'SQ', item(axial)),
    element(0x52009230, 'SQ', Buffer.concat(groups)),
    element(0x7fe00010, 'OW', Buffer.concat(frames.map(({ value }) => Buffer.from(new Uint16Array(256).fill(value).buffer)))),
  ]);
}

async function open(page: Page, buffer: Buffer) {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'enhanced.dcm', mimeType: 'application/dicom', buffer });
  await expect(page.locator('.dataset-overlay')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('body')).toHaveClass(/ready/);
}

async function valueShown(page: Page) {
  const box = await page.locator('body > canvas:not(.measure-overlay)').boundingBox({ timeout: 2000 }).catch(() => null);
  if (!box) return undefined; // between two planes
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2);
  return (await page.locator('#web-status-size').textContent())?.trim().split(/\s+/).pop();
}

test('browses slices by position, starting at the slice the file opened on', async ({ page }) => {
  await open(page, enhanced([{ z: 6, value: 600 }, { z: 0, value: 100 }, { z: 4, value: 400 }, { z: 2, value: 200 }]));
  const slice = page.locator('.dataset-overlay input[type=range]');
  await expect(slice).toHaveAttribute('max', '3');
  await expect(slice).toHaveValue('3');
  await expect.poll(() => valueShown(page)).toBe('600');
  for (const [position, value] of [['2', '400'], ['1', '200'], ['0', '100']]) {
    await page.keyboard.press('ArrowLeft');
    await expect(slice).toHaveValue(position);
    await expect.poll(() => valueShown(page)).toBe(value);
  }
});

test('lists the segments of a segmentation by name', async ({ page }) => {
  await open(page, enhanced([
    { z: 0, value: 21, segment: 2 }, { z: 0, value: 11, segment: 1 }, { z: 3, value: 12, segment: 1 },
  ], ['Liver', 'Tumor']));
  const series = page.locator('.dataset-overlay select');
  await expect(series.locator('option')).toHaveText(['1: Liver', '2: Tumor']);
  await expect(series.locator('option:checked')).toHaveText('2: Tumor');
  await series.selectOption({ label: '1: Liver' });
  await expect.poll(() => valueShown(page)).toBe('11');
  await page.locator('.dataset-overlay input[type=range]').press('ArrowRight');
  await expect.poll(() => valueShown(page)).toBe('12');
});

test('offers the slices of a Siemens mosaic one by one', async ({ page }) => {
  // 2 x 2 tiles of 16 x 16 pixels: three slices of one value each, one tile empty.
  const pixels = Uint16Array.from({ length: 1024 }, (_, i) => 100 * ((i % 32 < 16 ? 1 : 2) + (i < 512 ? 0 : 2)) % 400);
  await open(page, Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM', 'latin1'),
    element(0x00020010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0', 'latin1')),
    element(0x00080008, 'CS', text('ORIGINAL\\PRIMARY\\M\\ND\\MOSAIC')),
    element(0x00190010, 'LO', text('SIEMENS MR HEADER')),
    element(0x0019100a, 'US', us(3)),
    ...([[0x00280002, 1], [0x00280010, 32], [0x00280011, 32], [0x00280100, 16], [0x00280101, 16], [0x00280102, 15], [0x00280103, 0]]
      .map(([tag, value]) => element(tag, 'US', us(value)))),
    element(0x7fe00010, 'OW', Buffer.from(pixels.buffer)),
  ]));
  const size = page.locator('#web-status-size');
  const series = page.locator('.dataset-overlay select');
  await expect(series.locator('option')).toHaveText(['Mosaic', 'Single slices']);
  await expect(series.locator('option:checked')).toHaveText('Mosaic');
  await expect(size).toContainText('32x32');
  await series.selectOption({ label: 'Single slices' });
  await expect.poll(() => valueShown(page)).toBe('100');
  const slice = page.locator('.dataset-overlay input[type=range]');
  await expect(slice).toHaveAttribute('max', '2');
  for (const value of ['200', '300']) {
    await slice.press('ArrowRight');
    await expect.poll(() => valueShown(page)).toBe(value);
  }
  await page.mouse.move(2, 200);
  await expect(size).toContainText('16x16');
  await series.selectOption({ label: 'Mosaic' });
  await expect(size).toContainText('32x32');
});

test('puts the tiles of a whole-slide image together', async ({ page }) => {
  const ul = (value: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };
  // 40 x 30 pixels in tiles of 16 x 16; tile n holds the value 10 (n + 1).
  await open(page, Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM', 'latin1'),
    element(0x00020010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0', 'latin1')),
    element(0x00209311, 'CS', text('TILED_FULL')),
    element(0x00280002, 'US', us(1)),
    element(0x00280008, 'IS', text('6')),
    ...([[0x00280010, 16], [0x00280011, 16], [0x00280100, 16], [0x00280101, 16], [0x00280102, 15], [0x00280103, 0]]
      .map(([tag, value]) => element(tag, 'US', us(value)))),
    element(0x00480006, 'UL', ul(40)),
    element(0x00480007, 'UL', ul(30)),
    element(0x7fe00010, 'OW', Buffer.from(Uint16Array.from({ length: 6 * 256 }, (_, i) => 10 * (1 + Math.floor(i / 256))).buffer)),
  ]));
  const size = page.locator('#web-status-size');
  const series = page.locator('.dataset-overlay select');
  await expect(series.locator('option')).toHaveText(['Tiles', 'Whole slide']);
  await expect(page.locator('.dataset-overlay')).toContainText('Frame');
  await expect(size).toContainText('16x16');
  await series.selectOption({ label: 'Whole slide' });
  // Column 20 of row 15 lies in the second tile.
  await expect(size).toContainText('40x30');
  await expect.poll(() => valueShown(page)).toBe('20');
  await page.mouse.move(2, 200);
  await series.selectOption({ label: 'Tiles' });
  await expect(size).toContainText('16x16');
  await expect.poll(() => valueShown(page)).toBe('10');
});

test('reads a large file one frame at a time', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    (window as any).sentToDecoder = [];
    window.Worker = class extends NativeWorker {
      postMessage(message: any, transfer: any) {
        if (/^dicom/.test(message?.format)) { (window as any).sentToDecoder.push([message.format, message.buffer?.byteLength]); }
        super.postMessage(message, transfer);
      }
    };
  });
  const [side, frames] = [1024, 34];
  const pixels = Buffer.alloc(side * side * 2 * frames);
  for (let i = 0; i < frames; i++) { pixels.fill(us(i * 3 + 1), i * side * side * 2, (i + 1) * side * side * 2); }
  const path = testInfo.outputPath('large.dcm');
  await writeFile(path, Buffer.concat([Buffer.alloc(128), Buffer.from('DICM'),
    element(0x00020010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0', 'latin1')),
    element(0x00280002, 'US', us(1)), element(0x00280004, 'CS', text('MONOCHROME2')), element(0x00280008, 'IS', text(String(frames))),
    element(0x00280010, 'US', us(side)), element(0x00280011, 'US', us(side)),
    element(0x00280100, 'US', us(16)), element(0x00280101, 'US', us(16)), element(0x00280102, 'US', us(15)), element(0x00280103, 'US', us(0)),
    element(0x7fe00010, 'OW', pixels)]));
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path);
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => valueShown(page)).toBe('1');
  const slider = page.locator('.dataset-overlay input[type=range]').last();
  await slider.fill('33');
  await slider.dispatchEvent('input');
  await expect.poll(() => valueShown(page)).toBe('100');
  const sent: [string, number][] = await page.evaluate(() => (window as any).sentToDecoder);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.every(([format, bytes]) => format === 'dicom-ranged' && bytes < 4_000_000)).toBe(true);
});
