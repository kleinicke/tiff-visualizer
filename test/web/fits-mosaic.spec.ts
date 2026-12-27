import { test, expect } from '@playwright/test';
import fs from 'node:fs';

/**
 * A FITS image too large to hold whole opens as a pyramid scene
 * (media/modules/fits-processor.ts): a reduced overview first, finer regions
 * on zoom. The 192 MP file here is sparse: zeros except for one bright patch.
 */
const WIDTH = 16_000;
const HEIGHT = 12_000;

test('a huge FITS image opens as an overview and refines on zoom', async ({ page }, testInfo) => {
  const file = testInfo.outputPath('mosaic.fits');
  const cards = ['SIMPLE  =                    T', 'BITPIX  =                    8', 'NAXIS   =                    2',
    `NAXIS1  = ${String(WIDTH).padStart(20)}`, `NAXIS2  = ${String(HEIGHT).padStart(20)}`, 'END'];
  const handle = fs.openSync(file, 'w');
  fs.writeSync(handle, cards.map(card => card.padEnd(80)).join('').padEnd(2880), 0, 'latin1');
  // The middle of the picture; FITS stores the bottom row first.
  const value = (x: number, y: number) => 100 + (x * 3 + y * 7) % 100;
  for (let y = 5_900; y < 6_100; y++) {
    const row = Buffer.from(Array.from({ length: 200 }, (_, i) => value(7_900 + i, y)));
    fs.writeSync(handle, row, 0, row.length, 2880 + (HEIGHT - 1 - y) * WIDTH + 7_900);
  }
  fs.ftruncateSync(handle, 2880 + Math.ceil(WIDTH * HEIGHT / 2880) * 2880);
  fs.closeSync(handle);

  const logs: string[] = [];
  const errors: string[] = [];
  page.on('console', message => logs.push(message.text()));
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, set(factory) {
      Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, value: () => {
        const api = factory(); const post = api.postMessage;
        api.postMessage = (message: unknown) => {
          window.dispatchEvent(new CustomEvent('__fitsMessage', { detail: message }));
          return post(message);
        };
        return api;
      } });
    } });
  });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(file);
  const scene = page.locator('.pyramid-scene');
  await expect(scene).toBeVisible({ timeout: 30_000 });
  await expect(scene).toHaveAttribute('data-scene-width', String(WIDTH));
  await expect(scene).toHaveAttribute('data-scene-height', String(HEIGHT));
  expect(logs.filter(line => line.includes('ranged read failed'))).toEqual([]);

  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, '*'));
  await expect.poll(() => logs.some(line => line.includes('[Tiles] painted Full')), { timeout: 15_000 }).toBe(true);

  const box = (await scene.boundingBox())!;
  const viewport = page.viewportSize()!;
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  const messages = page.evaluate(() => new Promise<string>(resolve => {
    window.addEventListener('__fitsMessage', event => {
      const message = (event as CustomEvent).detail;
      if (message.type === 'pixelFocus' && message.value) { resolve(String(message.value)); }
    });
  }));
  await page.mouse.move(viewport.width / 2 + 5, viewport.height / 2 + 3);
  const [, x, y, fitsX, fitsY, sample] = /(\d+)x(\d+) \(FITS (\d+),(\d+)\)\s+(\S+)/.exec(await messages)!.map(Number);
  expect(Math.abs(x - (viewport.width / 2 + 5 - box.x) * WIDTH / box.width)).toBeLessThan(2);
  expect(sample).toBe(value(x, y));
  // As DS9 counts: from 1 at the bottom left of the whole picture.
  expect([fitsX, fitsY]).toEqual([x + 1, HEIGHT - y]);
  expect(errors).toEqual([]);
});
