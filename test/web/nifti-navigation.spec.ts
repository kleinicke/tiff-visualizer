import { test, expect, type Page } from '@playwright/test';
const { fixture } = require('../lib/nifti-fixtures.cjs');
const { gzipSync } = require('node:zlib');

async function pixel(page: Page) {
  return page.evaluate(() => new Promise<number[]>((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => reject(new Error('Pixel request timed out')), 5000);
    const listener = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.type !== 'automationResult' || message.id !== id) return;
      window.removeEventListener('__numpyMessage', listener); clearTimeout(timer);
      if (message.error?.includes('Original pixel data is not available')) resolve([]);
      else if (message.error) reject(new Error(message.error));
      else resolve(message.result.values);
    };
    window.addEventListener('__numpyMessage', listener);
    window.postMessage({ type: 'automationRequest', id, operation: 'pixel', args: { x: 0, y: 0 } }, location.origin);
  }));
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, set(factory) {
      Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, value: () => {
        const api = factory(); const post = api.postMessage;
        api.postMessage = (message: unknown) => {
          window.dispatchEvent(new CustomEvent('__numpyMessage', { detail: message }));
          return post(message);
        };
        return api;
      } });
    } });
    const NativeWorker = window.Worker;
    (window as any).__numpyRequests = [];
    window.Worker = class extends NativeWorker {
      postMessage(message: any, transfer: any) {
        if (message?.format === 'npy' || message?.format === 'volume-ranged') {
          (window as any).__numpyRequests.push({ bytes: message.buffer?.byteLength, offsets: message.options?.rangedOffsets });
        }
        super.postMessage(message, transfer);
      }
    };
  });
});

for (const compressed of [false, true]) {
  test(`NIfTI ${compressed ? 'gzip' : 'raw'} navigates cached Z and T planes`, async ({ page }) => {
    await page.goto('/');
    const timing = page.waitForEvent('console', message => message.text().includes('[Perf] NIfTI:'));
    const source = fixture(false);
    await page.locator('#web-file-input').setInputFiles({ name: compressed ? 'volume.nii.gz' : 'volume.nii', mimeType: 'application/octet-stream', buffer: compressed ? gzipSync(source) : source });
    // Of two slices the second is the middle one.
    await expect.poll(() => pixel(page)).toEqual([7]);
    const overlay = page.locator('.dataset-overlay');
    await expect(overlay.locator('.dataset-title-label')).toHaveText('NIfTI');
    expect((await timing).text()).toContain('[volume (worker)]');
    const z = overlay.locator('[data-axis="Z"] input[type=range]');
    const t = overlay.locator('[data-axis="T"] input[type=range]');
    await expect(z).toBeVisible(); await expect(t).toBeVisible();
    await z.fill('0'); await z.dispatchEvent('input');
    await expect.poll(() => pixel(page)).toEqual([-1]);
    await t.fill('1'); await t.dispatchEvent('input');
    await expect.poll(() => pixel(page)).toEqual([15]);
    const requests = await page.evaluate(() => (window as any).__numpyRequests);
    expect(requests.some((r: any) => r.bytes === 0)).toBe(true);
  });
}

for (const damaged of [false, true]) {
  test(`a large compressed NIfTI ${damaged ? 'says that it is damaged' : 'unpacks the rest after its middle slice'}`, async ({ page }) => {
    const [side, slices] = [512, 80];
    const source = Buffer.alloc(352 + side * side * slices * 2);
    fixture(false).copy(source, 0, 0, 352);
    [3, side, side, slices, 1, 1, 1, 1].forEach((n, i) => source.writeInt16LE(n, 40 + i * 2));
    source.writeInt16LE(4, 70); source.writeInt16LE(16, 72);
    source.writeFloatLE(352, 108); source.writeFloatLE(1, 112); source.writeFloatLE(0, 116);
    for (let z = 0; z < slices; z++) source.writeInt16LE(100 + z, 352 + z * side * side * 2);
    const packed = gzipSync(source);
    if (damaged) packed[packed.length - 6] ^= 1;
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'large.nii.gz', mimeType: 'application/octet-stream', buffer: packed });
    // The middle slice is far enough in that the whole volume is unpacked, which finds the damage.
    if (damaged) { await expect(page.getByText(/voxel data is damaged/).first()).toBeVisible(); return; }
    await expect.poll(() => pixel(page)).toEqual([140]);
    const z = page.locator('.dataset-overlay [data-axis="Z"] input[type=range]');
    await expect(z).toBeVisible();
    await page.waitForTimeout(1500);
    await z.fill('79'); await z.dispatchEvent('input');
    await expect.poll(() => pixel(page)).toEqual([179]);
  });
}

test('large raw NIfTI transfers only the header and selected plane', async ({ page }, testInfo) => {
  const { open } = await import('node:fs/promises');
  const path = testInfo.outputPath('large.nii');
  const source = fixture(false);
  const offset = 16 * 1024 * 1024;
  source.writeFloatLE(offset, 108);
  const file = await open(path, 'w');
  try {
    await file.write(source, 0, 352, 0);
    await file.write(source, 352, 32, offset);
  } finally { await file.close(); }
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path);
  await expect.poll(() => pixel(page)).toEqual([7]);
  for (const [axis, value, expected] of [['Z', '0', -1], ['T', '1', 15]] as const) {
    const slider = page.locator(`.dataset-overlay [data-axis="${axis}"] input[type=range]`);
    await slider.fill(value);
    await expect.poll(() => pixel(page)).toEqual([expected]);
  }
  const requests = await page.evaluate(() => (window as any).__numpyRequests);
  expect(requests).toEqual([8,0,16].flatMap(delta => [
    { bytes: 544, offsets: [0] }, { bytes: 552, offsets: [0, offset + delta] },
  ]));
});

for (const big of [false, true]) {
  test(`NIfTI-2 ${big ? 'big' : 'little'}-endian navigates scaled Z and T planes`, async ({ page }) => {
    const { fixture2 } = require('../lib/nifti-fixtures.cjs');
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'volume2.nii', mimeType: 'application/octet-stream', buffer: fixture2(big) });
    // Of two slices the second is the middle one.
    await expect.poll(() => pixel(page)).toEqual([7]);
    const overlay = page.locator('.dataset-overlay');
    const z = overlay.locator('[data-axis="Z"] input[type=range]');
    const t = overlay.locator('[data-axis="T"] input[type=range]');
    await z.fill('0'); await z.dispatchEvent('input');
    await expect.poll(() => pixel(page)).toEqual([-1]);
    await t.fill('1'); await t.dispatchEvent('input');
    await expect.poll(() => pixel(page)).toEqual([15]);
  });
}

for (const alpha of [false, true]) {
  test(`NIfTI ${alpha ? 'RGBA32' : 'RGB24'} voxels open as colour`, async ({ page }) => {
    const { rgbFixture } = require('../lib/nifti-fixtures.cjs');
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'colour.nii', mimeType: 'application/octet-stream', buffer: rgbFixture(alpha) });
    await expect.poll(() => pixel(page)).toEqual(alpha ? [10, 20, 30, 40] : [10, 20, 30]);
  });
}

test('large raw NIfTI-2 reads planes through the ranged path', async ({ page }, testInfo) => {
  const { fixture2 } = require('../lib/nifti-fixtures.cjs');
  const { open } = await import('node:fs/promises');
  const path = testInfo.outputPath('large2.nii');
  const source = fixture2(false);
  const offset = 16 * 1024 * 1024;
  source.writeBigInt64LE(BigInt(offset), 168);
  const file = await open(path, 'w');
  try {
    await file.write(source, 0, 544, 0);
    await file.write(source, 544, 32, offset);
  } finally { await file.close(); }
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path);
  await expect.poll(() => pixel(page)).toEqual([7]);
  const slider = page.locator('.dataset-overlay [data-axis="T"] input[type=range]');
  await slider.fill('1');
  await expect.poll(() => pixel(page)).toEqual([23]);
  const requests = await page.evaluate(() => (window as any).__numpyRequests);
  expect(requests.every((r: any) => r.bytes <= 552)).toBe(true);
});
