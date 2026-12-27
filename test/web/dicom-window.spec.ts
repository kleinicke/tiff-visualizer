import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import { createRequire } from 'node:module';

import { automation, captureViewerMessages } from './viewer-automation';

const UPNG = createRequire(__filename)('upng-js');

/**
 * A DICOM opens with the first window it stores. Its other windows and the
 * full range are in the normalization popover; the choice belongs to the open
 * file. Stored values never change.
 */

const status = (page: Page) => page.locator('#web-status-normalization');
type Named = { name: string; mimeType: string; buffer: Buffer };

async function level(page: Page, x: number, y: number): Promise<number> {
  const capture = await automation(page, 'capture').catch(() => null);
  if (!capture) return -1;
  const image = UPNG.decode(Uint8Array.from(Buffer.from(capture.png, 'base64')).buffer);
  return new Uint8Array(UPNG.toRGBA8(image)[0])[(y * image.width + x) * 4];
}
async function open(page: Page, files: Named[]) {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(files);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}
async function pick(page: Page, label: string) {
  await status(page).click();
  await page.locator('select[name=autoRange]').selectOption(label);
  await page.getByRole('button', { name: 'Apply' }).click();
}

function element(group: number, tag: number, vr: string, value: Buffer): Buffer {
  const long = ['OB', 'OW', 'SQ'].includes(vr);
  const head = Buffer.alloc(long ? 12 : 8);
  head.writeUInt16LE(group, 0); head.writeUInt16LE(tag, 2); head.write(vr, 4, 'latin1');
  if (long) head.writeUInt32LE(value.length, 8); else head.writeUInt16LE(value.length, 6);
  return Buffer.concat([head, value]);
}
const text = (value: string) => Buffer.from(value.length % 2 ? `${value} ` : value, 'latin1');
const us = (value: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };
function item(content: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt16LE(0xfffe, 0); head.writeUInt16LE(0xe000, 2); head.writeUInt32LE(content.length, 4);
  return Buffer.concat([head, content]);
}
const windowOf = (center: string, width: string) => [element(0x0028, 0x1050, 'DS', text(center)), element(0x0028, 0x1051, 'DS', text(width))];

/** A 4x1 image per frame. */
function dicom(name: string, samples: number[], { photometric = 'MONOCHROME2', window = [] as Buffer[], perFrame = [] as Buffer[] } = {}): Named {
  const pixels = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, i) => pixels.writeUInt16LE(sample, i * 2));
  const meta = Buffer.concat([element(0x0002, 0x0001, 'OB', Buffer.from([0, 1])), element(0x0002, 0x0010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0', 'latin1'))]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(meta.length);
  return { name, mimeType: 'application/dicom', buffer: Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM', 'latin1'), element(0x0002, 0x0000, 'UL', length), meta,
    element(0x0008, 0x0060, 'CS', text('OT')),
    element(0x0028, 0x0002, 'US', us(1)), element(0x0028, 0x0004, 'CS', text(photometric)),
    ...(samples.length > 4 ? [element(0x0028, 0x0008, 'IS', text(String(samples.length / 4)))] : []),
    element(0x0028, 0x0010, 'US', us(1)), element(0x0028, 0x0011, 'US', us(4)),
    element(0x0028, 0x0100, 'US', us(16)), element(0x0028, 0x0101, 'US', us(16)), element(0x0028, 0x0102, 'US', us(15)), element(0x0028, 0x0103, 'US', us(0)),
    ...window,
    ...(perFrame.length ? [element(0x5200, 0x9230, 'SQ', Buffer.concat(perFrame.map(content => item(element(0x0028, 0x9132, 'SQ', item(content))))))] : []),
    element(0x7fe0, 0x0010, 'OW', pixels),
  ]) };
}

const ct: Named = { name: 'ct.dcm', mimeType: 'application/dicom', buffer: fs.readFileSync('test-samples/dicom-windows/ct-three-windows.dcm') };

test('a CT opens with its stored window and offers the others', async ({ page }) => {
  await open(page, [ct]);
  await expect(status(page)).toHaveText('Soft tissue 40/400: [-160, 239]');
  expect(await level(page, 160, 160)).toBe(203); // 158 HU
  await pick(page, 'Lung -600/1500');
  await expect(status(page)).toHaveText('Lung -600/1500: [-1350, 149]');
  await expect.poll(() => level(page, 224, 240)).toBe(216); // -80 HU
  await pick(page, 'Full range');
  await expect(status(page)).toHaveText('Full range: [-1024, 2900]');
  await expect.poll(() => level(page, 160, 160)).toBe(77);
  expect((await automation(page, 'pixel', { x: 160, y: 160 })).values).toEqual([158]);
});

test('neither the window nor the picked one carries over to the next file', async ({ page }) => {
  await open(page, [ct, dicom('plain.dcm', [0, 100, 200, 400]), dicom('windowed.dcm', [0, 100, 200, 400], { window: windowOf('100.5', '201') })]);
  const tabs = page.locator('.web-image-tab-select');
  await tabs.nth(0).click();
  await pick(page, 'Bone 400/1800');
  await expect(status(page)).toHaveText(/^Bone 400\/1800/);
  await tabs.nth(1).click();
  await expect(status(page)).toHaveText('Auto-Norm: [0, 400]');
  await expect.poll(() => level(page, 2, 0)).toBe(128);
  await tabs.nth(2).click();
  await expect(status(page)).toHaveText('Window 100.5/201: [0, 200]');
  await expect.poll(() => level(page, 1, 0)).toBe(128);
  await tabs.nth(0).click();
  await expect(status(page)).toHaveText('Soft tissue 40/400: [-160, 239]');
});

test('an inverted image is drawn with its window, black and white swapped', async ({ page }) => {
  await open(page, [dicom('inverted.dcm', [0, 50, 200, 4000], { photometric: 'MONOCHROME1', window: windowOf('100.5', '201') })]);
  await expect(status(page)).toHaveText('Window 100.5/201: [0, 200]');
  const levels = await Promise.all([0, 1, 2, 3].map(x => level(page, x, 0)));
  expect(levels).toEqual([255, 191, 0, 0]);
});

test('an enhanced file is drawn with the window of each frame', async ({ page }) => {
  await open(page, [dicom('frames.dcm', [0, 100, 200, 400, 0, 100, 200, 400],
    { perFrame: [Buffer.concat(windowOf('100.5', '201')), Buffer.concat(windowOf('200.5', '401'))] })]);
  await expect(status(page)).toHaveText('Window 100.5/201: [0, 200]');
  await page.locator('.dataset-overlay input[type=range]').first().fill('1');
  await expect(status(page)).toHaveText('Window 200.5/401: [0, 400]');
  await expect.poll(() => level(page, 1, 0)).toBe(64);
  // Frames of one file keep the picked range.
  await pick(page, 'Full range');
  await page.locator('.dataset-overlay input[type=range]').first().fill('0');
  await expect.poll(async () => (await automation(page, 'inspect').catch(() => null)) && level(page, 2, 0)).toBe(128);
  await expect(status(page)).toHaveText('Full range: [0, 400]');
});
