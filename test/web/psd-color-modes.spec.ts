import * as path from 'node:path';

import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages } from './viewer-automation';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { writeDeepPsd } = require('../lib/deep-psd.cjs');

/**
 * ag-psd refuses Lab, duotone and multichannel documents outright ("Color
 * mode not supported"), so they did not open at all. Their composite now
 * decodes in Rust, without layers: Lab converted to sRGB, duotone in gray,
 * multichannel as inks on white. 16-bit documents keep 16-bit samples.
 *
 * Stored channels the picture leaves out (saved selections, spot plates) are
 * offered by the Channel control.
 */

const canvas = 'body > canvas:not(.measure-overlay)';

/** A raw PSD of `width` x 2 whose channel `c` holds `values[c]` everywhere. */
function psd(mode: number, depth: 8 | 16, values: number[], names: string[], width = 4): { name: string; mimeType: string; buffer: Buffer } {
  const u16 = (...list: number[]) => { const b = Buffer.alloc(2 * list.length); list.forEach((v, i) => b.writeUInt16BE(v, 2 * i)); return b; };
  const u32 = (value: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(value); return b; };
  const block = Buffer.concat(names.map(name => Buffer.concat([u32(name.length + 1), u16(...[...name].map(c => c.charCodeAt(0)), 0)])));
  const resources = names.length ? Buffer.concat([Buffer.from('8BIM'), u16(1045, 0), u32(block.length), block]) : Buffer.alloc(0);
  const planes = values.map(value => depth === 16 ? u16(...Array<number>(width * 2).fill(value)) : Buffer.alloc(width * 2, value));
  return {
    name: 'channels.psd', mimeType: 'image/vnd.adobe.photoshop',
    buffer: Buffer.concat([Buffer.from('8BPS'), u16(1), Buffer.alloc(6), u16(values.length), u32(2), u32(width), u16(depth, mode),
      u32(0), u32(resources.length), resources, u32(0), u16(0), ...planes]),
  };
}

async function pixel(page: import('@playwright/test').Page, x: number, y: number): Promise<number[]> {
  return page.locator(canvas).evaluate((element: HTMLCanvasElement, [px, py]) => {
    const copy = document.createElement('canvas');
    copy.width = element.width;
    copy.height = element.height;
    const context = copy.getContext('2d')!;
    context.drawImage(element, 0, 0);
    return Array.from(context.getImageData(px, py, 1, 1).data);
  }, [x, y]);
}

test('a Lab PSD opens as its sRGB composite', async ({ page }) => {
  await page.goto('/');
  // 16x8 of Lab (136, 180, 60): L 53, a +52, b -68, a violet.
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/psd_lab_8bit.psd'));
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => page.locator(canvas).evaluate((e: HTMLCanvasElement) => e.width)).toBe(16);
  const [r, g, b] = await pixel(page, 8, 4);
  // littleCMS gives 162, 91, 247.
  expect(Math.abs(r - 162)).toBeLessThanOrEqual(2);
  expect(Math.abs(g - 91)).toBeLessThanOrEqual(2);
  expect(Math.abs(b - 247)).toBeLessThanOrEqual(2);
});

test('a duotone PSD opens as its gray composite', async ({ page }) => {
  await page.goto('/');
  // 16x8, gray x * 16.
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/psd_duotone_8bit.psd'));
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(() => page.locator(canvas).evaluate((e: HTMLCanvasElement) => e.width)).toBe(16);
  expect((await pixel(page, 5, 2)).slice(0, 3)).toEqual([80, 80, 80]);
});

test('a 16-bit Lab PSD opens as 16-bit sRGB samples', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  // The same violet stored at 16 bits as PackBits rows.
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/psd_lab_16bit.psd'));
  await expect(page.locator('body')).toHaveClass(/ready/);
  const inspect = await automation(page, 'inspect');
  expect([inspect.width, inspect.height, inspect.sourceNumericType, inspect.typeMax]).toEqual([16, 8, 'uint16', 65535]);
  const [r, g, b, a] = (await automation(page, 'pixel', { x: 8, y: 4 })).values as number[];
  expect(Math.abs(r / 257 - 162)).toBeLessThanOrEqual(2);
  expect(Math.abs(g / 257 - 91)).toBeLessThanOrEqual(2);
  expect(Math.abs(b / 257 - 247)).toBeLessThanOrEqual(2);
  expect(a).toBe(65535);
});

test('a saved selection and a spot plate can be viewed on their own', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(psd(3, 16, [1000, 20000, 40000, 65535, 300], ['Hair', 'PANTONE 185 C']));
  await expect(page.locator('body')).toHaveClass(/ready/);
  const values = async () => (await automation(page, 'pixel', { x: 1, y: 1 })).values;
  await expect.poll(values).toEqual([1000, 20000, 40000, 65535]);

  const control = page.locator('[data-nav-key="layered:Channel"] select');
  expect(await control.locator('option').allTextContents()).toEqual(['Picture', 'Red', 'Green', 'Blue', 'Hair', 'PANTONE 185 C']);
  // The bar about the document stays visible above the control and below the toolbar.
  const [toolbar, bar, overlay] = await Promise.all(['.web-toolbar', '.layered-preview-overlay', '.dataset-overlay']
    .map(async selector => (await page.locator(selector).boundingBox())!));
  expect(bar.y).toBeGreaterThanOrEqual(toolbar.y + toolbar.height);
  expect(overlay.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  await control.selectOption({ label: 'PANTONE 185 C' });
  await expect.poll(values).toEqual([300]);
  const inspect = await automation(page, 'inspect');
  expect([inspect.channels, inspect.sourceNumericType, inspect.typeMax]).toEqual([1, 'uint16', 65535]);
  await control.selectOption({ label: 'Hair' });
  await expect.poll(async () => (await pixel(page, 1, 1)).slice(0, 3)).toEqual([255, 255, 255]);
  await control.selectOption({ label: 'Picture' });
  await expect.poll(values).toEqual([1000, 20000, 40000, 65535]);

  // A document whose picture shows every channel has no control.
  await page.locator('#web-file-input').setInputFiles({ ...psd(3, 8, [10, 20, 30], []), name: 'plain.psd' });
  await expect.poll(async () => (await pixel(page, 1, 1)).slice(0, 3)).toEqual([10, 20, 30]);
  await expect(control).toBeHidden();
});

test('a multichannel PSD shows its inks on white', async ({ page }) => {
  await page.goto('/');
  // Full cyan, no magenta, half yellow; stored 0 is full ink.
  await page.locator('#web-file-input').setInputFiles(psd(7, 8, [0, 255, 128], ['Cyan', 'Magenta', 'Yellow']));
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect.poll(async () => (await pixel(page, 1, 1)).slice(0, 3)).toEqual([0, 255, 128]);
  await page.locator('[data-nav-key="layered:Channel"] select').selectOption({ label: 'Yellow' });
  await expect.poll(async () => (await pixel(page, 1, 1)).slice(0, 3)).toEqual([128, 128, 128]);
});

for (const depth of [16, 32]) test(`a large ${depth}-bit PSD decodes on the worker pool and keeps its samples`, async ({ page }) => {
  await page.addInitScript(() => {
    const kinds: string[] = (window as any).workerJobs = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (message?.kind) { kinds.push(message.kind); }
      return (post as any).call(this, message, ...rest);
    };
  });
  await captureViewerMessages(page);
  await page.goto('/');
  const sample = (c: number, x: number, y: number) => c === -1 ? 0.5 : (c + 1) * ((x >> 4) + (y >> 4)) / 1024;
  const bytes = writeDeepPsd({
    width: 1700, height: 1300, depth,
    layers: [
      { left: 0, top: 0, right: 1700, bottom: 1300, channels: [0, 1, 2], compression: 3, sample, name: 'Base' },
      { left: 100, top: 40, right: 300, bottom: 240, channels: [-1, 0, 1, 2], compression: 2, sample, name: 'Half' },
    ],
    composite: { channels: 3, compression: 1, sample },
  });
  await page.locator('#web-file-input').setInputFiles({ name: 'deep.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from(bytes) });
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  const inspect = await automation(page, 'inspect');
  expect([inspect.width, inspect.height, inspect.sourceNumericType]).toEqual([1700, 1300, depth === 16 ? 'uint16' : 'float32']);
  const at = [1000, 700] as const;
  const expected = [0, 1, 2].map(c => depth === 16 ? Math.round(sample(c, ...at) * 65535) : Math.fround(sample(c, ...at)));
  const values = async () => ((await automation(page, 'pixel', { x: at[0], y: at[1] })).values as number[]).slice(0, 3);
  expect(await values()).toEqual(expected);
  expect(await page.evaluate(() => (window as any).workerJobs)).toContain('psd-rows');

  const shown = await pixel(page, ...at);
  await page.locator('.layered-preview-overlay').getByRole('button', { name: 'Open Layers' }).dispatchEvent('click');
  await expect(page.locator('.layers-panel .layer-name')).toHaveText(['Half', 'Base']);
  await expect.poll(async () => (await pixel(page, ...at)).map((v, c) => Math.abs(v - shown[c]) <= 1)).toEqual([true, true, true, true]);
});
