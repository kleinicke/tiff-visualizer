import { expect, test, type Page } from '@playwright/test';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { encodeExr } = require('../lib/exr-fixture.js');

/**
 * How an EXR picture is laid out and blended: colours that already contain
 * their alpha, a stored part at its place in the frame, and pixels that are
 * not square.
 */

async function open(page: Page, name: string, buffer: Buffer) {
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 20_000 });
}

/** The straight RGBA bytes drawn at image positions, as an exported PNG holds them. */
async function drawn(page: Page, points: number[][]): Promise<number[][]> {
  const { png } = await automation(page, 'capture');
  const { width, height } = await automation(page, 'inspect');
  return page.evaluate(async ({ png, points, width, height }) => {
    const image = new Image();
    image.src = png.startsWith('data:') ? png : `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return points.map(([x, y]) => [...context.getImageData(Math.floor((x + 0.5) * image.width / width), Math.floor((y + 0.5) * image.height / height), 1, 1).data]);
  }, { png, points, width, height });
}

const overBlack = ([r, g, b, a]: number[]) => [r, g, b].map(value => value * a / 255);
const encode = (light: number) => 255 * Math.min(1, light) ** (1 / 2.2);
const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;
const size = async (page: Page) => { const { width, height } = await automation(page, 'inspect'); return [width, height]; };

async function use(page: Page, label: string, checked: boolean) {
  await page.locator('canvas:visible').first().click({ button: 'right' });
  const item = page.getByRole('menuitem', { name: label });
  await expect(item).toHaveText(checked ? `✓ ${label}` : label);
  await item.click();
}

for (const gpu of [true, false]) {
  test(`glow without alpha and soft edges keep their light ${gpu ? 'on the GPU' : 'on the CPU'}`, async ({ page }) => {
    // Glow, a half covered white edge, nothing at all, a solid colour, light over white.
    const colors = [[0.6, 0.2, 0, 0], [0.5, 0.5, 0.5, 0.5], [0, 0, 0, 0], [0.1, 0.4, 0.8, 1], [3, 1, 0.5, 0.2]];
    const problems = collectProblems(page);
    await captureViewerMessages(page);
    if (!gpu) {
      await page.addInitScript(() => {
        const get = HTMLCanvasElement.prototype.getContext as any;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: any[]) {
          return type === 'webgl2' ? null : get.call(this, type, ...rest);
        } as any;
      });
    }
    await page.goto('/');
    await open(page, 'glow.exr', encodeExr({ width: 40, height: 8, channels: ['R', 'G', 'B', 'A'], sample: (x: number, _y: number, c: number) => colors[x >> 3][c] }));
    const shown = await drawn(page, colors.map((_, i) => [i * 8 + 4, 4]));
    colors.forEach((color, i) => overBlack(shown[i]).forEach((value, c) =>
      expect(Math.abs(value - encode(color[c])), `${color} drawn as ${shown[i]}`).toBeLessThanOrEqual(2)));
    // What is empty stays transparent.
    expect(shown[2][3]).toBe(0);
    expect(shown[3][3]).toBe(255);
    const [r, g, b, a] = await pixel(page, 4, 4);
    expect([r, g, b, a].map(value => Math.round(value * 1000) / 1000)).toEqual([0.6, 0.2, 0, 0]);
    expect(problems).toEqual([]);
  });
}

test('a stored part is shown at its place in the frame', async ({ page }) => {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  const sample = (x: number, y: number, c: number) => [0.1 + x / 40, 0.5, y / 20][c];
  await open(page, 'part.exr', encodeExr({ width: 20, height: 10, left: 30, top: 15, frameWidth: 80, frameHeight: 60, channels: ['R', 'G', 'B'], sample }));
  expect(await size(page)).toEqual([80, 60]);
  expect((await pixel(page, 35, 17))[0]).toBeCloseTo(0.1 + 5 / 40, 5);
  const shown = await drawn(page, [[35, 17], [5, 5], [60, 40]]);
  expect(Math.abs(shown[0][1] - encode(0.5))).toBeLessThanOrEqual(2);
  expect(shown.slice(1)).toEqual([[0, 0, 0, 255], [0, 0, 0, 255]]);
  // What is not stored does not count.
  const region = await automation(page, 'region', { x: 0, y: 0, width: 80, height: 60 });
  expect(JSON.stringify(region)).toContain('0.1');
  // The switch brings the stored part alone back, for this file and the next.
  await use(page, 'Show Full Frame', true);
  await expect.poll(() => size(page)).toEqual([20, 10]);
  expect((await pixel(page, 5, 2))[0]).toBeCloseTo(0.1 + 5 / 40, 5);
  await open(page, 'next.exr', encodeExr({ width: 20, height: 10, left: 3, top: 4, frameWidth: 80, frameHeight: 60, channels: ['R', 'G', 'B'], sample }));
  expect(await size(page)).toEqual([20, 10]);
  await use(page, 'Show Full Frame', false);
  await expect.poll(() => size(page)).toEqual([80, 60]);
  expect(problems).toEqual([]);
});

test('around a part with an alpha channel the frame is transparent', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  await open(page, 'part.exr', encodeExr({ width: 20, height: 10, left: 30, top: 15, frameWidth: 80, frameHeight: 60, channels: ['R', 'G', 'B', 'A'], sample: () => 1 }));
  expect(await drawn(page, [[5, 5], [35, 17]])).toEqual([[0, 0, 0, 0], [255, 255, 255, 255]]);
});

test('pixels stored outside the frame are kept', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  await open(page, 'overscan.exr', encodeExr({ width: 40, height: 20, left: -10, top: -5, frameWidth: 20, frameHeight: 30, channels: ['R', 'G', 'B'], sample: () => 0.5 }));
  expect(await size(page)).toEqual([40, 35]);
});

test('wide pixels are drawn wide and keep their values', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  await open(page, 'wide.exr', encodeExr({ width: 40, height: 40, pixelAspect: 2, channels: ['R', 'G', 'B'], sample: (x: number) => x / 40 }));
  const shape = async () => { const box = (await page.locator('canvas:visible').first().boundingBox())!; return box.width / box.height; };
  expect(await size(page)).toEqual([40, 40]);
  expect(await shape()).toBeCloseTo(2, 1);
  await use(page, 'Show Real Pixel Shape', true);
  await expect.poll(shape).toBeCloseTo(1, 1);
  await use(page, 'Show Real Pixel Shape', false);
  await expect.poll(shape).toBeCloseTo(2, 1);
  expect((await pixel(page, 20, 3))[0]).toBeCloseTo(0.5, 5);
});
