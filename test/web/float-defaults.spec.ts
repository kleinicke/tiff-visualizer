import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import { createRequire } from 'node:module';

import { automation, captureViewerMessages } from './viewer-automation';

const UPNG = createRequire(__filename)('upng-js');

/**
 * How float images open: colour EXR with 1.0 as white and gamma, one channel
 * of float samples on its own range, and colour float files on 0..1. A range
 * the user chose stays for the next image of the same kind.
 */

const status = (page: Page) => page.locator('#web-status-normalization');

/** Displayed colour of one pixel. */
async function shown(page: Page, x: number, y: number): Promise<number[]> {
  const { png } = await automation(page, 'capture');
  const image = UPNG.decode(Uint8Array.from(Buffer.from(png, 'base64')).buffer);
  const data = new Uint8Array(UPNG.toRGBA8(image)[0]);
  return [...data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
}

type Named = { name: string; mimeType: string; buffer: Buffer };
async function open(page: Page, files: Named | Named[]) {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(files);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}

/** A 4x1 image per file, so the capture's columns are the samples. */
function pfm(name: string, samples: number[], channels: 1 | 3): Named {
  const data = Buffer.alloc(samples.length * 4);
  samples.forEach((sample, i) => data.writeFloatLE(sample, i * 4));
  return { name, mimeType: 'application/octet-stream', buffer: Buffer.concat([Buffer.from(`${channels === 1 ? 'Pf' : 'PF'}\n4 1\n-1.0\n`), data]) };
}
function tiff(name: string, samples: number[], channels: 1 | 3): Named {
  const data = Buffer.alloc(samples.length * 4);
  samples.forEach((sample, i) => data.writeFloatLE(sample, i * 4));
  const tags = [[256, 3, 4], [257, 3, 1], [258, 3, 32], [259, 3, 1], [262, 3, channels === 1 ? 1 : 2], [273, 4, 8],
    [277, 3, channels], [278, 3, 1], [279, 4, data.length], [339, 3, 3]];
  const bits = channels === 3 ? 8 + data.length : 0; // three SHORTs do not fit into the entry
  const extra = channels === 3 ? Buffer.from([32, 0, 32, 0, 32, 0, 3, 0, 3, 0, 3, 0]) : Buffer.alloc(0);
  const ifd = Buffer.alloc(2 + tags.length * 12 + 4);
  ifd.writeUInt16LE(tags.length, 0);
  tags.forEach(([tag, type, value], i) => {
    const at = 2 + i * 12;
    const triple = channels === 3 && (tag === 258 || tag === 339);
    ifd.writeUInt16LE(tag, at); ifd.writeUInt16LE(type, at + 2);
    ifd.writeUInt32LE(triple ? 3 : 1, at + 4);
    ifd.writeUInt32LE(triple ? bits + (tag === 339 ? 6 : 0) : value, at + 8);
  });
  const header = Buffer.alloc(8);
  header.write('II'); header.writeUInt16LE(42, 2); header.writeUInt32LE(8 + data.length + extra.length, 4);
  return { name, mimeType: 'image/tiff', buffer: Buffer.concat([header, data, extra, ifd]) };
}

const GRAY = [100, 150, 200, 300];
const COLOR = [0, 0.25, 1, 0.5, 0.5, 0.5, 2, 0, 0, 1, 1, 1];
for (const [kind, make] of [['pfm', pfm], ['tif', tiff]] as const) {
  test(`a gray float ${kind} opens on its own range, a colour one on 0 to 1`, async ({ page, browser }) => {
    await open(page, make(`depth.${kind}`, GRAY, 1));
    await expect(status(page)).toHaveText('Auto-Norm: [100, 300]');
    expect([await shown(page, 0, 0), await shown(page, 1, 0), await shown(page, 3, 0)]).toEqual([[0, 0, 0], [64, 64, 64], [255, 255, 255]]);
    const other = await browser.newPage();
    await open(other, make(`colour.${kind}`, COLOR, 3));
    await expect(status(other)).toHaveText('Gamma-Norm');
    // A colour PFM is linear light; what a colour TIFF holds is not known, so it is shown as stored.
    await expect(other.locator('#web-status-gamma')).toHaveText(kind === 'pfm' ? 'γ: 1.0→2.2' : 'γ: 2.2→2.2');
    expect([await shown(other, 0, 0), await shown(other, 2, 0)]).toEqual([[0, kind === 'pfm' ? 136 : 64, 255], [255, 0, 0]]);
    await other.close();
  });
}

const exr = (file: string): Named => ({ name: file, mimeType: 'image/x-exr', buffer: fs.readFileSync(`test-samples/${file}`) });

test('a colour EXR shows 1.0 as white with gamma, whatever its brightest pixel is', async ({ page }) => {
  await open(page, exr('exr_render_with_lamp.exr'));
  await expect(status(page)).toHaveText('Gamma-Norm');
  await expect(page.locator('#web-status-gamma')).toHaveText('γ: 1.0→2.2');
  const { values } = await automation(page, 'pixel', { x: 210, y: 150 });
  const pixel = await shown(page, 210, 150);
  pixel.forEach((level, c) => expect(Math.abs(level - 255 * values[c] ** (1 / 2.2))).toBeLessThanOrEqual(1));
});

test('a Radiance HDR shows 1.0 as white with gamma', async ({ page }) => {
  await open(page, { name: 'pool.hdr', mimeType: 'image/vnd.radiance', buffer: fs.readFileSync('test-samples/hdr_pool_rgb.hdr') });
  await expect(page.locator('#web-status-gamma')).toHaveText('γ: 1.0→2.2');
  const { values } = await automation(page, 'pixel', { x: 5, y: 5 });
  const pixel = await shown(page, 5, 5);
  pixel.forEach((level, c) => expect(Math.abs(level - 255 * Math.min(1, values[c]) ** (1 / 2.2))).toBeLessThanOrEqual(1));
});

test('switching between colour and data layers of one EXR switches the display', async ({ page }) => {
  await open(page, exr('exr_multilayer_aovs.exr'));
  const select = page.locator('.dataset-overlay label', { hasText: /^Channels\b/ }).locator('select');
  await expect(status(page)).toHaveText('Gamma-Norm');
  await select.selectOption({ label: 'ViewLayer.Vector.W' }); // 80 + i/8 over 8x6 pixels
  await expect(status(page)).toHaveText('Auto-Norm: [80, 85.875]');
  await expect.poll(async () => [await shown(page, 0, 0), await shown(page, 7, 5)]).toEqual([[0, 0, 0], [255, 255, 255]]);
  await select.selectOption({ index: 0 });
  await expect(status(page)).toHaveText('Gamma-Norm');
});

test('a range the user set stays for the next gray float image', async ({ page }) => {
  await open(page, [pfm('a.pfm', GRAY, 1), pfm('b.pfm', [100, 200, 200, 400], 1)]);
  const tabs = page.locator('.web-image-tab-select');
  await tabs.nth(0).click();
  await expect(status(page)).toHaveText('Auto-Norm: [100, 300]');
  await status(page).click();
  await page.locator('input[name=minimum]').fill('0');
  await page.locator('input[name=maximum]').fill('400');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(status(page)).toHaveText('Norm: [0, 400]');
  await tabs.nth(1).click();
  await expect(status(page)).toHaveText('Norm: [0, 400]');
  await expect.poll(() => shown(page, 1, 0)).toEqual([128, 128, 128]);
});
