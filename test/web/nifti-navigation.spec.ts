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
        if (message?.format === 'npy' || message?.format === 'nifti-ranged') {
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
    await expect.poll(() => pixel(page)).toEqual([-1]);
    const overlay = page.locator('.dataset-overlay');
    await expect(overlay.locator('.dataset-title-label')).toHaveText('NIfTI');
    expect((await timing).text()).toContain('[nifti (worker)]');
    const z = overlay.locator('[data-axis="Z"] input[type=range]');
    const t = overlay.locator('[data-axis="T"] input[type=range]');
    await expect(z).toBeVisible(); await expect(t).toBeVisible();
    await z.fill('1'); await z.dispatchEvent('input');
    await expect.poll(() => pixel(page)).toEqual([7]);
    await t.fill('1'); await t.dispatchEvent('input');
    await expect.poll(() => pixel(page)).toEqual([23]);
    const requests = await page.evaluate(() => (window as any).__numpyRequests);
    expect(requests.some((r: any) => r.bytes === 0)).toBe(true);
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
  await expect.poll(() => pixel(page)).toEqual([-1]);
  for (const [axis, expected] of [['Z', 7], ['T', 23]] as const) {
    const slider = page.locator(`.dataset-overlay [data-axis="${axis}"] input[type=range]`);
    await slider.fill('1');
    await expect.poll(() => pixel(page)).toEqual([expected]);
  }
  const requests = await page.evaluate(() => (window as any).__numpyRequests);
  expect(requests).toEqual([0,8,24].flatMap(delta => [
    { bytes: 352, offsets: [0] }, { bytes: 360, offsets: [0, offset + delta] },
  ]));
});
