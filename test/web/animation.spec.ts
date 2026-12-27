import { expect, test, type Page } from '@playwright/test';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { encodeApng, encodePng } = require('../lib/png-fixture.js');

/**
 * Animated PNG, WebP and AVIF files play on opening. Paused, every frame can be
 * looked at with its own values.
 */

const SIZE = { width: 64, height: 48 };
/** Frame k is (10 + 40k, 5, 200), with a white square moving along the top. */
const color = (frame: number) => [10 + 40 * frame, 5, 200];
const inSquare = (frame: number, x: number, y: number) => y < 16 && x >= frame * 16 && x < frame * 16 + 16;
const apng = (depth: 8 | 16, plays = 0, count = 4) => encodeApng(Array.from({ length: count }, (_, frame) => ({
  ...SIZE, ctype: 2, depth,
  sample: (x: number, y: number, c: number) => (inSquare(frame, x, y) ? 255 : color(frame)[c]) * (depth === 16 ? 256 : 1),
})), plays);

// The same four frames written by Pillow, 60 ms each: lossless WebP, and AVIF of quality 100.
const WEBP = 'UklGRroBAABXRUJQVlA4WAoAAAACAAAAPwAALwAAQU5JTQYAAAAAAAAAAABBTk1GXAAAAAAAAAAAAD8AAC8AADwAAAJWUDhMQwAAAC8/wAsAD/AC/SvU/wZ5/oMHatu2Yfj/005bs0f0fyAS4C8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAzj8AQU5NRlwAAAAAAAAAAAA/AAAvAAA8AAAAVlA4TEMAAAAvP8ALAA/wAv3LNP8Gef6DB2rbtmH4/9NOW7NH9H8gSOAzAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgLMPAEFOTUZcAAAAAAAAAAAAPwAALwAAPAAAAFZQOExDAAAALz/ACwAP8AL9a5X+Bnn+gwdq27Zh+P/TTluzR/R/ICDhNwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAODcAwBBTk1GYgAAAAAAAAAAAD8AAC8AADwAAABWUDhMSQAAAC8/wAsAD/ACfQVpGzDK2x3lv0Ge//AD1LZtw/D/p522Zo/o/0AAyXcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABw5gEA';
const AVIF = 'AAAALGZ0eXBhdmlzAAAAAGF2aWZhdmlzbXNmMWlzbzhtaWYxbWlhZk1BMUEAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAPtAAAAQQAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAQAAAADAAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBIAAAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAACzm1vb3YAAAB4bXZoZAEAAAAAAAAA51a0LQAAAADnVrQtAAAD6P//////////AAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAJOdHJhawAAAGh0a2hkAQAAAQAAAADnVrQtAAAAAOdWtC0AAAABAAAAAP//////////AAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAABAAAAAMAAAAAAALGVkdHMAAAAkZWxzdAEAAAEAAAABAAAAAAAAAPAAAAAAAAAAAAABAAAAAAGybWRpYQAAACxtZGhkAQAAAAAAAADnVrQtAAAAAOdWtC0AAAPoAAAAAAAAAPBVxAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAABXW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAR1zdGJsAAAAlXN0c2QAAAAAAAAAAQAAAIVhdjAxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAMABIAAAASAAAAAAAAAABCkFPTSBDb2RpbmcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAADGF2MUOBIAAAAAAAE2NvbHJuY2x4AAEADQAGgAAAABBjY3N0AAAAAHwAAAAAAAAYc3R0cwAAAAAAAAABAAAABAAAADwAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAQAAAABAAAAJHN0c3oAAAAAAAAAAAAAAAQAAABBAAAArAAAAFQAAAAQAAAAFHN0Y28AAAAAAAAAAQAAA+0AAAAUc3RzcwAAAAAAAAABAAAAAQAAAVltZGF0EgAKDSAAAAKv95tfJAQ0GkAyLhAAgADX/glihAU7rj/mZyHxeHZnC9pYaKCezC2OYhTGoNsQyzbq+uH8Au+ZTMASADJIIAPgQAAAPQACAN0rIEaoUQRcS09Pd0HikDm/MGz/e9AhgyT6ray3DZMQ9ZtLtXIRc5b3oJsw2X+Z2yUehMDIoJLaiyVzGb4RMl4wA8EAAEB6AAQAAuLHXXKPqq+VeSJBnqPlXQ2rDscTbutE6V6qozfRFTjfdzrELEj5YhTu2VJFojqa5ffOSdd+ydYwjT5SbDxbPkt/jTZJh6E4VP+03QigvbATZ+jAEgAyUDAEAggAAXoABAAIBsUkSN0ZTr8vr6M7ueUdnXbZNZJ1g7bVe0is1aJ0GrfLmp8wOERo1Kh5Tbv1yx8ka4WSFZzW/uL8sH7KhXINu0VT0RKgEgAyDDAGAA0AAUaAAQCjEA==';

const FILES = [
  { name: 'eight.png', buffer: () => apng(8), scale: 1, tolerance: 0 },
  { name: 'sixteen.png', buffer: () => apng(16), scale: 256, tolerance: 0 },
  { name: 'four.webp', buffer: () => Buffer.from(WEBP, 'base64'), scale: 1, tolerance: 0 },
  { name: 'four.avif', buffer: () => Buffer.from(AVIF, 'base64'), scale: 1, tolerance: 3 },
];

async function open(page: Page, name: string, buffer: Buffer) {
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 20_000 });
}

const row = (page: Page) => page.locator('[data-nav-key="sel:Frame"]');
const slider = (page: Page) => row(page).locator('input[type=range]');
const pixel = async (page: Page, x: number, y: number): Promise<number[]> => (await automation(page, 'pixel', { x, y })).values;

/** The red that is painted below the squares, which tells the frame on screen. */
const paintedRed = (page: Page) => page.evaluate(() => {
  const canvas = [...document.querySelectorAll('canvas')].find(entry => entry.width === 64 && entry.height === 48 && entry.isConnected);
  const copy = new OffscreenCanvas(64, 48).getContext('2d')!;
  copy.drawImage(canvas!, 0, 0);
  return copy.getImageData(5, 40, 1, 1).data[0];
});
const paintedFrame = async (page: Page) => Math.round((await paintedRed(page) - 10) / 40);

/** The frames seen on screen within a second. */
async function framesSeen(page: Page) {
  const seen = new Set<number>();
  for (let i = 0; i < 25; i++) { seen.add(await paintedFrame(page)); await page.waitForTimeout(40); }
  return seen.size;
}

for (const { name, buffer, scale, tolerance } of FILES) {
  test(`${name} plays, stops, and every frame has its own values`, async ({ page }) => {
    const problems = collectProblems(page);
    await captureViewerMessages(page);
    await page.goto('/');
    await open(page, name, buffer());
    const near = async (x: number, y: number, expected: number[]) => {
      const values = await pixel(page, x, y);
      values.slice(0, 3).forEach((value, c) => expect(Math.abs(value - expected[c] * scale), `${values}`).toBeLessThanOrEqual(tolerance));
    };

    await expect.poll(() => framesSeen(page)).toBe(4);
    await expect(page.locator('.dataset-note')).toHaveText('Values of frame 1 until you pause');
    await row(page).getByRole('button', { name: 'Pause Frame' }).click();
    await expect(row(page).getByRole('button', { name: 'Play Frame' })).toBeVisible();
    await expect(page.locator('.dataset-note')).toBeHidden();
    expect(await framesSeen(page)).toBe(1);
    const held = Number(await slider(page).inputValue());
    await near(5, 40, color(held));
    if (!tolerance) { expect(await paintedFrame(page)).toBe(held); }

    // Any frame, forwards and back.
    for (const frame of [3, 1, 2]) {
      await slider(page).fill(String(frame));
      await expect.poll(() => paintedFrame(page)).toBe(frame);
      await expect.poll(async () => Math.round((await pixel(page, 5, 40))[0] / scale / 40 - 0.25)).toBe(frame);
      await near(5, 40, color(frame));
      await near(frame * 16 + 8, 8, [255, 255, 255]);
    }

    // The arrow keys step, also over the end of a pause.
    await slider(page).blur();
    await page.keyboard.press(await page.locator('.dataset-axis-hint').first().textContent().then(hint => hint!.includes('[') ? ']' : 'ArrowRight'));
    await expect.poll(() => paintedFrame(page)).toBe(3);

    await row(page).getByRole('button', { name: 'Play Frame' }).click();
    await expect(page.locator('.dataset-note')).toHaveText('Values of frame 4 until you pause');
    await expect.poll(() => framesSeen(page)).toBe(4);
    expect(problems).toEqual([]);
  });
}

test('a setting that changes the picture holds the frame on screen', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  await open(page, 'eight.png', apng(8));
  await expect.poll(() => framesSeen(page)).toBe(4);
  await page.evaluate(() => window.postMessage({ type: 'updateSettings', settings: { brightness: { offset: 1 } } }, location.origin));
  await expect(row(page).getByRole('button', { name: 'Play Frame' })).toBeVisible();
  const held = Number(await slider(page).inputValue());
  await expect.poll(() => pixel(page, 5, 40)).toEqual(color(held));
  // Played on, every frame keeps the brightness and shows its own values.
  await row(page).getByRole('button', { name: 'Play Frame' }).click();
  await expect.poll(async () => (await pixel(page, 5, 40))[0]).not.toBe(color(held)[0]);
  await row(page).getByRole('button', { name: 'Pause Frame' }).click();
});

test('an animation that ends stays at its last frame', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  await open(page, 'once.png', apng(8, 1));
  await expect(row(page).getByRole('button', { name: 'Play Frame' })).toBeVisible({ timeout: 10_000 });
  await expect(slider(page)).toHaveValue('3');
  await expect.poll(() => pixel(page, 5, 40)).toEqual(color(3));
});

test('partial frames build on the ones before', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  const flat = (values: number[]) => (_x: number, _y: number, c: number) => values[c];
  await open(page, 'partial.png', encodeApng([
    { ...SIZE, ctype: 6, depth: 8, sample: flat([40, 50, 60, 255]) },
    { width: 10, height: 10, x: 20, y: 10, ctype: 6, depth: 8, sample: flat([200, 100, 0, 51]), blend: 1, dispose: 2 },
    { width: 4, height: 4, x: 0, y: 0, ctype: 6, depth: 8, sample: flat([1, 2, 3, 0]) },
  ]));
  await slider(page).fill('1');
  await expect.poll(() => pixel(page, 25, 15)).toEqual([72, 60, 48, 255]);
  await slider(page).fill('2');
  await expect.poll(() => pixel(page, 1, 1)).toEqual([1, 2, 3, 0]);
  expect(await pixel(page, 25, 15)).toEqual([40, 50, 60, 255]);
});

test('a still picture opened next has no frames', async ({ page }) => {
  await page.goto('/');
  await open(page, 'eight.png', apng(8));
  await expect(row(page)).toBeVisible();
  await open(page, 'still.png', Buffer.from(encodePng({ ...SIZE, ctype: 2, depth: 8, sample: () => 90 })));
  await expect(row(page)).toBeHidden();
});
