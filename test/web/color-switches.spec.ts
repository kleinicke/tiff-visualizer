import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { encodePng, withChunks } = require('../lib/png-fixture.js');

/**
 * "Interpret as Light" (PQ and HLG pictures) and "Convert Colors to sRGB" (EXR
 * in other primaries) change what is drawn and nothing else, are off until
 * they are used, and give the first picture back when they are turned off.
 */

/** The PQ code, 0 to 1, for a light level in nits. */
const pq = (nits: number) => {
  const y = (nits / 10000) ** 0.1593017578125;
  return ((0.8359375 + 18.8515625 * y) / (1 + 18.6875 * y)) ** 78.84375;
};
const NITS = [0, 1, 10, 50, 100, 203, 1000, 4000];

async function open(page: Page, name: string, buffer: Buffer) {
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 20_000 });
}

const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;

/** The bytes on screen at image positions along row `y`. */
async function drawn(page: Page, xs: number[], y: number): Promise<number[][]> {
  const { png } = await automation(page, 'capture');
  const { width, height } = await automation(page, 'inspect');
  return page.evaluate(async ({ png, xs, y, width, height }) => {
    const image = new Image();
    image.src = png.startsWith('data:') ? png : `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return xs.map(x => [...context.getImageData(Math.floor((x + 0.5) * image.width / width), Math.floor((y + 0.5) * image.height / height), 1, 1).data.slice(0, 3)]);
  }, { png, xs, y, width, height });
}

const menuItem = (page: Page, label: string) => page.getByRole('menuitem', { name: new RegExp(label.replace(/[()]/g, '\\$&')) });

async function openMenu(page: Page) {
  await page.locator('canvas:visible, img.scale-to-fit:visible').first().click({ button: 'right' });
  await expect(page.getByRole('menuitem').first()).toBeVisible();
}

async function use(page: Page, label: string, checked: boolean) {
  await openMenu(page);
  const item = menuItem(page, label);
  await expect(item).toHaveText(checked ? `✓ ${label}` : label);
  await item.click();
}

/** What the display shows for light, white paper being white. */
const shownLight = (nits: number) => Math.min(255, 255 * (nits / 203) ** (1 / 2.2));
const patches = NITS.map((_, i) => i * 8 + 4);
const LIGHT = 'Interpret as Light (HDR)';
const SRGB = 'Convert Colors to sRGB';

for (const depth of [8, 16]) for (const ctype of [0, 2, 6]) {
  test(`a ${depth}-bit PQ PNG of colour type ${ctype} can show its light`, async ({ page }) => {
    const top = 2 ** depth - 1;
    const sample = (x: number, _y: number, c: number) => c === 3 ? top : Math.round(top * pq(NITS[x >> 3]));
    const png = withChunks(Buffer.from(encodePng({ width: 64, height: 16, ctype, depth, sample })), [['cICP', [9, 16, 0, 1]]]);
    const problems = collectProblems(page);
    await captureViewerMessages(page);
    await page.goto('/');
    await open(page, 'pq.png', png);
    const before = await drawn(page, patches, 4);
    const stored = await pixel(page, 52, 4);
    const region = await automation(page, 'region', { x: 0, y: 0, width: 64, height: 16 });

    await use(page, LIGHT, false);
    await expect.poll(async () => (await drawn(page, patches, 4))[6]).toEqual([255, 255, 255]);
    const light = await drawn(page, patches, 4);
    NITS.forEach((nits, i) => {
      // One step of an 8-bit code is a few percent of light.
      for (const value of light[i]) { expect(Math.abs(value - shownLight(nits)), `${nits} nits drawn as ${light[i]}`).toBeLessThanOrEqual(depth === 8 ? 5 : 2); }
    });
    expect(await pixel(page, 52, 4)).toEqual(stored);
    expect((await automation(page, 'region', { x: 0, y: 0, width: 64, height: 16 })).rows[0].mean).toBe(region.rows[0].mean);

    // Lowered exposure brings back what is brighter than white.
    await automation(page, 'display', { settings: { brightness: { offset: -3 } } });
    await expect.poll(async () => Math.abs((await drawn(page, patches, 4))[6][0] - shownLight(1000 / 8))).toBeLessThanOrEqual(5);
    await automation(page, 'display', { settings: { brightness: { offset: 0 } } });

    await use(page, LIGHT, true);
    await expect.poll(() => drawn(page, patches, 4)).toEqual(before);
    expect(problems).toEqual([]);
  });
}

test('the light of a pixel is read out in nits, and the switch stays on for the next file', async ({ page }) => {
  const png = (transfer: number) => withChunks(Buffer.from(encodePng({ width: 64, height: 16, ctype: 2, depth: 16,
    sample: (x: number) => Math.round(65535 * (transfer === 16 ? pq(NITS[x >> 3]) : 0.75)) })), [['cICP', [9, transfer, 0, 1]]]);
  await captureViewerMessages(page);
  await page.goto('/');
  await open(page, 'pq.png', png(16));
  await use(page, LIGHT, false);
  const hover = async () => {
    const box = await page.locator('canvas:visible').first().boundingBox();
    if (!box) return;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.move(box.x + box.width * 52.5 / 64, box.y + box.height * 0.5);
  };
  await hover();
  await expect(page.locator('body')).toContainText('1000 nits');
  await open(page, 'hlg.png', png(18));
  await expect.poll(async () => { await hover(); return page.locator('body').innerText(); }).toMatch(/20[234] nits/);
  await openMenu(page);
  await expect(menuItem(page, LIGHT)).toHaveText(`✓ ${LIGHT}`);
});

test('ordinary pictures offer neither switch', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  for (const file of ['test-samples/png_u16_gray.png', 'test-samples/avif_10bit_420.avif', 'test-samples/exr_zip_pool_f32.exr']) {
    await open(page, file.split('/').pop()!, fs.readFileSync(file));
    await openMenu(page);
    await expect(menuItem(page, LIGHT)).toHaveCount(0);
    await expect(menuItem(page, SRGB)).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
});

test('a PQ AVIF shows its light and its 10-bit values together', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/');
  await open(page, 'pq.avif', fs.readFileSync('test-samples/avif_pq_10bit.avif'));
  // As before without the switch: the browser's 8-bit conversion.
  expect((await automation(page, 'inspect')).typeMax).toBe(255);
  const before = await drawn(page, patches, 4);
  await use(page, LIGHT, false);
  await expect.poll(async () => (await automation(page, 'inspect')).typeMax).toBe(1023);
  for (const [i, nits] of NITS.entries()) {
    const values = await pixel(page, patches[i], 4);
    for (const value of values.slice(0, 3)) { expect(Math.abs(value - 1023 * pq(nits)), `${nits} nits read as ${values}`).toBeLessThanOrEqual(3); }
  }
  const light = await drawn(page, patches, 4);
  NITS.forEach((nits, i) => expect(Math.abs(light[i][1] - shownLight(nits)), `${nits} nits drawn as ${light[i]}`).toBeLessThanOrEqual(5));
  await use(page, LIGHT, true);
  await expect.poll(async () => (await automation(page, 'inspect')).typeMax).toBe(255);
  expect(await drawn(page, patches, 4)).toEqual(before);
});

/** An uncompressed float RGB EXR, one scanline a block, with ACES2065-1 primaries. */
function acesExr(width: number, height: number, rgb: (x: number, y: number) => number[]): Buffer {
  const i32 = (...values: number[]) => { const out = Buffer.alloc(values.length * 4); values.forEach((v, i) => out.writeInt32LE(v, i * 4)); return out; };
  const f32 = (...values: number[]) => { const out = Buffer.alloc(values.length * 4); values.forEach((v, i) => out.writeFloatLE(v, i * 4)); return out; };
  const attribute = (name: string, type: string, value: Buffer) => Buffer.concat([Buffer.from(`${name}\0${type}\0`), i32(value.length), value]);
  const channels = Buffer.concat([...['B', 'G', 'R'].map(name => Buffer.concat([Buffer.from(`${name}\0`), i32(2, 0, 1, 1)])), Buffer.from([0])]);
  const window = i32(0, 0, width - 1, height - 1);
  const header = Buffer.concat([
    i32(20000630, 2), attribute('channels', 'chlist', channels), attribute('compression', 'compression', Buffer.from([0])),
    attribute('chromaticities', 'chromaticities', f32(0.7347, 0.2653, 0, 1, 0.0001, -0.077, 0.32168, 0.33767)),
    attribute('dataWindow', 'box2i', window), attribute('displayWindow', 'box2i', window),
    attribute('lineOrder', 'lineOrder', Buffer.from([0])), attribute('pixelAspectRatio', 'float', f32(1)),
    attribute('screenWindowCenter', 'v2f', f32(0, 0)), attribute('screenWindowWidth', 'float', f32(1)), Buffer.from([0]),
  ]);
  const blocks = Array.from({ length: height }, (_, y) => Buffer.concat([i32(y, width * 12),
    ...[2, 1, 0].map(c => f32(...Array.from({ length: width }, (_, x) => rgb(x, y)[c])))]));
  const table = Buffer.alloc(height * 8);
  blocks.forEach((block, y) => table.writeBigUInt64LE(BigInt(header.length + table.length + y * block.length), y * 8));
  return Buffer.concat([header, table, ...blocks]);
}

test('an ACES EXR can be shown in sRGB colours', async ({ page }) => {
  // Linear sRGB patches, and the same through the published sRGB to ACES2065-1 matrix.
  const srgb = [[1, 1, 1], [0.5, 0.1, 0.1], [0.1, 0.5, 0.1], [0.1, 0.1, 0.5]];
  const toAces = [[0.4397010, 0.3829780, 0.1773350], [0.0897923, 0.8134230, 0.0967616], [0.0175440, 0.1115440, 0.8707040]];
  const aces = srgb.map(color => toAces.map(row => row[0] * color[0] + row[1] * color[1] + row[2] * color[2]));
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  const file = acesExr(32, 8, x => aces[x >> 3]);
  await open(page, 'aces.exr', file);
  const xs = [4, 12, 20, 28];
  const before = await drawn(page, xs, 4), stored = await pixel(page, 12, 4);
  const encode = (value: number) => 255 * Math.min(1, value) ** (1 / 2.2);
  aces.forEach((color, i) => color.forEach((value, c) => expect(Math.abs(before[i][c] - encode(value))).toBeLessThanOrEqual(2)));
  await use(page, SRGB, false);
  await expect.poll(async () => (await drawn(page, xs, 4))[1]).not.toEqual(before[1]);
  const converted = await drawn(page, xs, 4);
  srgb.forEach((color, i) => color.forEach((value, c) => expect(Math.abs(converted[i][c] - encode(value)), `${color} drawn as ${converted[i]}`).toBeLessThanOrEqual(2)));
  expect(await pixel(page, 12, 4)).toEqual(stored);
  // The next frame opens the same way.
  await open(page, 'aces2.exr', file);
  await expect.poll(() => drawn(page, xs, 4)).toEqual(converted);
  await use(page, SRGB, true);
  await expect.poll(() => drawn(page, xs, 4)).toEqual(before);
  expect(problems).toEqual([]);
});

test('the light of a PQ PNG replaces a native first paint and gives it back', async ({ page }) => {
  // In VS Code the browser's own picture is on screen before the viewer starts.
  await page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (object: Blob | MediaSource) => {
      const url = create(object);
      if (object instanceof File) {
        const image = document.createElement('img');
        image.id = 'native-fast-preview';
        image.className = 'scale-to-fit';
        image.src = url;
        document.body.appendChild(image);
        (window as any).__tiffVisualizerBootstrap = { nativeImage: image, visibleTotalMs: null };
      }
      return url;
    };
  });
  const png = withChunks(Buffer.from(encodePng({ width: 64, height: 16, ctype: 2, depth: 16,
    sample: (x: number) => Math.round(65535 * pq(NITS[x >> 3])) })), [['cICP', [9, 16, 0, 1]]]);
  await captureViewerMessages(page);
  await page.goto('/');
  await open(page, 'pq.png', png);
  await expect(page.locator('img#native-fast-preview')).toBeVisible();
  const before = await drawn(page, patches, 4);
  await use(page, LIGHT, false);
  await expect.poll(async () => Math.abs((await drawn(page, patches, 4))[3][0] - shownLight(50))).toBeLessThanOrEqual(2);
  await use(page, LIGHT, true);
  await expect.poll(async () => {
    const after = await drawn(page, patches, 4);
    return Math.max(...after.flat().map((value, i) => Math.abs(value - before.flat()[i])));
  }).toBeLessThanOrEqual(1);
});
