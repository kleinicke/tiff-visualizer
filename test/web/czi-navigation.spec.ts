import { test, expect } from '@playwright/test';
import path from 'node:path';
import { automation, captureViewerMessages } from './viewer-automation';

test('CZI keeps the latest requested plane while decoding and clears its loading light', async ({ page }) => {
  await captureViewerMessages(page);
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      postMessage(message: any, transfer: any) {
        if (String(message?.format || '').startsWith('czi')) {
          setTimeout(() => super.postMessage(message, transfer), 400);
        } else super.postMessage(message, transfer);
      }
    };
  });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/scientific/synthetic-stack.czi'));
  const ranges = page.locator('.dataset-overlay input[type=range]');
  await expect(ranges.first()).toBeVisible();
  const slider = ranges.last();
  const max = Number(await slider.getAttribute('max'));
  expect(max).toBeGreaterThan(0);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue('1');
  // Press again while the first decode is deliberately delayed. The controls
  // must advance immediately, and the completed older plane must not reset them.
  await page.keyboard.press('ArrowRight');
  const target = String(2 % (max + 1));
  await expect(slider).toHaveValue(target);
  await expect(page.locator('.dataset-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 15000 });
  await expect(slider).toHaveValue(target);
  await expect(page.locator('body')).toHaveClass(/ready/);
  // Each Z plane has the same ramp offset by 40. Keep the range fixed
  // so we can see the pixels change even when the canvas is reused.
  await automation(page, 'display', { settings: {
    normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: false },
  } });
  await page.evaluate(() => {
    const state = { frames: 0, presses: 0 };
    (window as any).__scrub = state;
    const sample = document.createElement('canvas');
    sample.width = sample.height = 1;
    const ctx = sample.getContext('2d', { willReadFrequently: true })!;
    const read = () => {
      const shown = document.querySelector<HTMLCanvasElement>('body > canvas:not(.measure-overlay)')!;
      ctx.drawImage(shown, 0, 0);
      return ctx.getImageData(0, 0, 1, 1).data[0];
    };
    (window as any).__shown = read;
    let previous = read();
    const timer = setInterval(() => {
      const value = read();
      if (value !== previous) { state.frames++; previous = value; }
      state.presses++;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
    }, 40);
    (window as any).__stopScrub = () => clearInterval(timer);
  });
  try {
    await expect.poll(() => page.evaluate(() => (window as any).__scrub.frames), { timeout: 10000 }).toBeGreaterThanOrEqual(2);
  } finally { await page.evaluate(() => (window as any).__stopScrub()); }
  const presses = await page.evaluate(() => (window as any).__scrub.presses);
  const finalTarget = String((Number(target) + presses) % (max + 1));
  await expect(slider).toHaveValue(finalTarget);
  await expect(page.locator('.dataset-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 15000 });
  await expect(slider).toHaveValue(finalTarget);
  await expect.poll(() => page.evaluate(() => (window as any).__shown())).toBe(40 * Number(finalTarget));
  expect((await automation(page, 'pixel', { x: 1, y: 1 })).values).toEqual([1 + 40 * Number(finalTarget)]);
});
