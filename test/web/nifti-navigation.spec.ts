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
        if (message?.format === 'npy') {
          (window as any).__numpyRequests.push({ bytes: message.buffer?.byteLength, dataset: message.options?.numpyDataset });
        }
        super.postMessage(message, transfer);
      }
    };
  });
});

for (const compressed of [false, true]) {
  test(`NIfTI ${compressed ? 'gzip' : 'raw'} navigates cached Z and T planes`, async ({ page }) => {
    await page.goto('/');
    const source = fixture(false);
    await page.locator('#web-file-input').setInputFiles({ name: compressed ? 'volume.nii.gz' : 'volume.nii', mimeType: 'application/octet-stream', buffer: compressed ? gzipSync(source) : source });
    await expect.poll(() => pixel(page)).toEqual([-1]);
    const overlay = page.locator('.dataset-overlay');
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
