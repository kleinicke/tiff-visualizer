import { test, expect } from '@playwright/test';
import { fromFile } from 'geotiff';
import { open, writeFile } from 'node:fs/promises';
import { scalarTiff, scalarTiffHeader } from './scalar-tiff';
import { wideTiff } from '../lib/wide-tiff.js';
import { captureViewerMessages } from './viewer-automation';

// Opt-in real-file regression: TIFF_LARGE_SAMPLE=/path/to/large.tif
// npx playwright test --config web/playwright.config.ts large-tiff
const sample = process.env.TIFF_LARGE_SAMPLE;
test('opens a large scalar TIFF, picks original values, and streams zoomed detail', async ({ page }) => {
  test.skip(!sample, 'Set TIFF_LARGE_SAMPLE to a large single-page float32 TIFF');
  test.setTimeout(120_000);
  const source = await fromFile(sample!);
  try {
    const image = await source.getImage();
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles(sample!);
    const scene = page.locator('.pyramid-scene');
    await expect(scene).toBeVisible({ timeout: 90_000 });
    await expect(page.locator('body')).toHaveClass(/ready/);
    await expect(scene).toHaveAttribute('data-scene-width', String(image.getWidth()));
    await expect(page.locator('.dataset-resolution')).toHaveAttribute('title', /Generated preview/);
    await expect(page.locator('.nav-overlay')).not.toContainText('Auto');
    const titleBox = (await page.locator('.dataset-title').boundingBox())!;
    const scaleBox = (await page.locator('.dataset-resolution').boundingBox())!;
    expect(Math.abs((titleBox.y + titleBox.height / 2) - (scaleBox.y + scaleBox.height / 2))).toBeLessThan(2);
    const before = await page.locator('.dataset-title-label').boundingBox();
    await page.locator('.nav-overlay').evaluate(el => el.classList.add('dataset-overlay--loading'));
    expect(await page.locator('.dataset-title-label').boundingBox()).toEqual(before);
    await page.locator('.nav-overlay').evaluate(el => el.classList.remove('dataset-overlay--loading'));
    const size = await scene.locator('.pyramid-base').evaluate((el: HTMLCanvasElement) => ({ width: el.width, height: el.height }));
    expect(size.width).toBeLessThanOrEqual(4096);
    expect(size.height).toBeLessThanOrEqual(4096);

    const checkPicker = async () => {
      const box = (await scene.boundingBox())!;
      const viewport = page.viewportSize()!;
      const x = Math.min(viewport.width - 80, Math.max(80, box.x + box.width * 0.51));
      const y = Math.min(viewport.height - 100, Math.max(100, box.y + box.height * 0.53));
      await page.mouse.move(x - 2, y - 2);
      await page.mouse.move(x, y);
      const status = page.locator('#web-status-size');
      await expect(status).toContainText(/\d+x\d+/, { timeout: 15_000 });
      await expect(status).not.toContainText('overview', { timeout: 15_000 });
      const text = await status.innerText();
      const match = text.match(/(\d+)x(\d+)\s+([^\s]+)/)!;
      expect(match).toBeTruthy();
      const px = Number(match[1]), py = Number(match[2]);
      const rasters = await image.readRasters({ window: [px, py, px + 1, py + 1] });
      // Resolution text is gone; wait for the actual original-value upgrade.
      await expect.poll(async () => {
        const current = (await status.innerText()).match(/(\d+)x(\d+)\s+([^\s]+)/);
        return current?.[3];
      }).toBe(Number(rasters[0][0]).toPrecision(4));
    };
    await checkPicker();
    for (const [scale, detail] of [['0.2', '1/4'], ['0.5', '1/2']]) {
      await page.locator('#web-status-zoom').click();
      await page.locator('#web-control-popover select[name="scale"]').selectOption(scale);
      await page.locator('#web-control-popover button[type="submit"]').click();
      await expect(page.locator('[data-resolution="detail"]')).toHaveText(detail, { timeout: 30_000 });
      await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 30_000 });
      await expect(scene.locator('.pyramid-tile').first()).toBeVisible();
      const tiles = await scene.locator('.pyramid-tile').evaluateAll(elements =>
        elements.map(el => ({ width: (el as HTMLCanvasElement).width, height: (el as HTMLCanvasElement).height })));
      await expect(page.locator('[data-resolution="preview"]')).toHaveCount(0);
      expect(tiles.every(tile => tile.width <= 2048)).toBe(true);
      expect(tiles.reduce((sum, tile) => sum + tile.width * tile.height, 0)).toBeLessThanOrEqual(32_000_000);
      await checkPicker();
    }
    // Just past 1/2, full-width strips covering 1100 / 0.55 rows of
    // the 20480-wide sample used to exceed 32 MP and clear every detail tile.
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 0.55 }, '*'));
    await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1', { timeout: 30_000 });
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 30_000 });
    await expect(page.locator('[data-resolution="preview"]')).toHaveCount(0);
    await expect(scene.locator('.pyramid-tile').first()).toBeVisible();
    await checkPicker();
    await page.locator('#web-status-zoom').click();
    await page.locator('#web-control-popover select[name="scale"]').selectOption('1');
    await page.locator('#web-control-popover button[type="submit"]').click();
    await expect(scene.locator('.pyramid-tile').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1');
    await checkPicker();
    // A new gesture while strips are in flight must converge on the latest zoom.
    for (const scale of ['2', '0.5', '1']) {
      await page.locator('#web-status-zoom').click();
      await page.locator('#web-control-popover select[name="scale"]').selectOption(scale);
      await page.locator('#web-control-popover button[type="submit"]').click();
    }
    await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1');
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
    await checkPicker();
  } finally { await source.close(); }
});

// A tiled float file also needs intermediate detail. Otherwise crossing the
// preview threshold can demand more full-size tiles than the cache can hold.
test('keeps detail across the half-scale boundary in a tiled Zstd preview', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles('test-samples/large/preview_pool_f32.tif');
  const scene = page.locator('.pyramid-scene');
  await expect(scene).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-resolution="preview"]')).toHaveText('1/4');
  for (const [scale, detail] of [[0.4, '1/2'], [0.55, '1:1'], [0.45, '1/2']] as const) {
    await page.evaluate(value => window.postMessage({ type: 'setScale', scale: value }, '*'), scale);
    await expect(page.locator('[data-resolution="detail"]')).toHaveText(detail, { timeout: 15_000 });
    await expect(page.locator('[data-resolution="preview"]')).toHaveCount(0);
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 15_000 });
    await expect(scene.locator('.pyramid-tile').first()).toBeVisible();
  }
});

// A previously supported ~100 MP file must retain the ordinary full-raster path.
test('keeps a 100 MP TIFF at full resolution without a preview readout', async ({ page }) => {
  const medium = process.env.TIFF_MEDIUM_SAMPLE;
  test.skip(!medium, 'Set TIFF_MEDIUM_SAMPLE to the 100 MP example');
  test.setTimeout(120_000);
  const source = await fromFile(medium!);
  try {
    const image = await source.getImage();
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles(medium!);
    await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 90_000 });
    const canvas = page.locator('body > canvas:not(.measure-overlay)');
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveJSProperty('width', image.getWidth(), { timeout: 90_000 });
    await expect(canvas).toHaveJSProperty('height', image.getHeight());
    await expect(page.locator('.pyramid-scene')).toHaveCount(0);
    await expect(page.locator('.nav-overlay')).toBeHidden();
  } finally { await source.close(); }
});

// Default to deterministic images with distinct ranges. TIFF_SCALAR_DIR can
// point to the 26 MP benchmark versions for a real-file run.
test('opens native scalar TIFF views and reads original samples after switches', async ({ page }, testInfo) => {
  const directory = process.env.TIFF_SCALAR_DIR;
  test.setTimeout(120_000);
  await page.goto('/');
  const canvas = page.locator('body > canvas:not(.measure-overlay)');
  for (const [kind, Carrier] of [['uint8', Uint8Array], ['uint16', Uint16Array], ['float32', Float32Array]] as const) {
    const file = directory ? `${directory}/${kind}.tif` : testInfo.outputPath(`${kind}.tif`);
    if (!directory) {
      const samples = new Carrier(1024 * 768);
      for (let i = 0; i < samples.length; i++) {
        samples[i] = kind === 'float32' ? -10.25 - (i % 251) / 8 : kind === 'uint16' ? 51000 + i % 12000 : i % 251;
      }
      await writeFile(file, scalarTiff(samples, 1024, Carrier.BYTES_PER_ELEMENT * 8, kind === 'float32' ? 3 : 1));
    }
    const source = await fromFile(file);
    try {
      const image = await source.getImage();
      const load = page.waitForEvent('console', message =>
        message.text().includes('[Perf] TIFF:') && message.text().includes('native TIFF view'));
      await page.locator('#web-file-input').setInputFiles(file);
      await load;
      await expect(canvas).toHaveJSProperty('width', image.getWidth());
      await expect(canvas).toHaveJSProperty('height', image.getHeight());
      const box = (await canvas.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.48, box.y + box.height * 0.46);
      await page.mouse.move(box.x + box.width * 0.51, box.y + box.height * 0.53);
      const status = page.locator('#web-status-size');
      await expect(status).toContainText(/\d+x\d+\s+\S+/);
      const [, x, y, displayed] = (await status.innerText()).match(/(\d+)x(\d+)\s+(\S+)/)!;
      const values = await image.readRasters({ window: [+x, +y, +x + 1, +y + 1] });
      const value = Number(values[0][0]);
      expect(displayed).toBe(kind === 'float32' ? value.toPrecision(4) : String(value));
    } finally { await source.close(); }
  }
});

test('zooms and picks original samples inside a single 496 MiB raw strip', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  const width = 8321, height = 15625;
  const path = testInfo.outputPath('single-strip.tif');
  const file = await open(path, 'w');
  try {
    const header = scalarTiffHeader(width, height, 32, 3);
    await file.write(header);
    await file.truncate(header.length + width * height * 4);
    // Values depend on both coordinates, including positions the preview skips.
    const patch = Buffer.alloc(256 * 4);
    for (let y = 7700; y < 7956; y++) {
      for (let i = 0; i < 256; i++) patch.writeFloatLE((y - 7700) * 256 + i, i * 4);
      await file.write(patch, 0, patch.length, header.length + (y * width + 4032) * 4);
    }
  } finally { await file.close(); }

  await page.goto('/');
  const load = page.waitForEvent('console', message =>
    message.text().includes('[Perf] TIFF:') && message.text().includes('file-backed raw preview'));
  const workers: string[] = [];
  page.on('worker', worker => workers.push(worker.url()));
  await page.locator('#web-file-input').setInputFiles(path);
  const scene = page.locator('.pyramid-scene');
  await expect(scene).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-resolution="preview"]')).toHaveText('1/4');
  for (const [scale, label] of [[0.45, '1/2'], [1, '1:1']] as const) {
    await page.evaluate(value => window.postMessage({ type: 'setScale', scale: value }, '*'), scale);
    await expect(page.locator('[data-resolution="detail"]')).toHaveText(label, { timeout: 10_000 });
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
    await expect(page.locator('[data-resolution="preview"]')).toHaveCount(0);
    const box = (await scene.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2 + 5, box.y + box.height / 2 + 7);
    await expect.poll(async () => {
      const match = (await page.locator('#web-status-size').innerText()).match(/(\d+)x(\d+)\s+(\S+)/);
      if (!match) return false;
      const expected = (Number(match[2]) - 7700) * 256 + Number(match[1]) - 4032;
      return expected > 0 && match[3] === expected.toPrecision(4);
    }).toBe(true);
  }
  await load;
  expect(workers, 'the raw preview and zoom do not require a separate decode worker or strip pool').toEqual([]);
});

test('keeps half-scale detail with 31-row PackBits strips', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  const width = 8192, height = 16000, rows = 31;
  const strips = Math.ceil(height / rows);
  const header = scalarTiffHeader(width, height, 32, 3);
  const offset = header.length + strips * 8;
  const rowBytes = width * 4 / 128 * 2;
  const bytes = Buffer.alloc(offset + height * rowBytes);
  bytes.set(header);
  const entry = (index: number) => 10 + index * 12;
  bytes.writeUInt16LE(32773, entry(3) + 8);
  bytes.writeUInt32LE(rows, entry(7) + 8);
  for (const [index, table] of [[5, header.length], [8, header.length + strips * 4]]) {
    bytes.writeUInt32LE(strips, entry(index) + 4);
    bytes.writeUInt32LE(table, entry(index) + 8);
    for (let i = 0; i < strips; i++) {
      const first = i * rows;
      bytes.writeUInt32LE(index === 5 ? offset + first * rowBytes : Math.min(height - first, rows) * rowBytes,
        table + i * 4);
    }
  }
  // 129 repeats the next byte 128 times. The 1/4 preview sees only
  // even rows, so picking odd rows must go back to the original strips.
  bytes.fill(Buffer.concat([Buffer.alloc(rowBytes).fill(Buffer.from([129, 63])),
    Buffer.alloc(rowBytes).fill(Buffer.from([129, 64]))]), offset);
  const path = testInfo.outputPath('packbits-31.tif');
  await writeFile(path, bytes);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path);
  const scene = page.locator('.pyramid-scene');
  await expect(scene).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-resolution="preview"]')).toHaveText('1/4');
  for (const [scale, label] of [[0.45, '1/2'], [0.55, '1:1'], [0.49, '1/2']] as const) {
    await page.evaluate(value => window.postMessage({ type: 'setScale', scale: value }, '*'), scale);
    await expect(page.locator('[data-resolution="detail"]')).toHaveText(label, { timeout: 15_000 });
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 15_000 });
    await expect(page.locator('[data-resolution="preview"]')).toHaveCount(0);
    const box = (await scene.boundingBox())!;
    const x = box.x + box.width / 2;
    let y = Math.floor(box.y + box.height / 2);
    const rowAt = (screenY: number) => Math.floor((screenY - box.y) * height / box.height);
    while (y < box.y + box.height && rowAt(y) % 2 === 0) y++;
    expect(rowAt(y) % 2).toBe(1);
    await page.mouse.move(x, y);
    const expected = Buffer.alloc(4, 64).readFloatLE().toPrecision(4);
    await expect(page.locator('#web-status-size')).toContainText('x' + rowAt(y) + ' ' + expected);
  }
});

test('zooming as soon as a wide TIFF opens keeps the center in view', async ({ page }) => {
  const { bytes } = wideTiff(8);
  await captureViewerMessages(page);
  await page.goto('/');
  await page.evaluate(() => {
    // Zoom after the initial fit, before the next animation frame.
    window.addEventListener('__testViewerMessage', function ready(event) {
      if ((event as CustomEvent).detail.type !== 'size' || !document.querySelector('.pyramid-scene')) return;
      window.removeEventListener('__testViewerMessage', ready);
      queueMicrotask(() => window.dispatchEvent(new MessageEvent('message', {
        origin: location.origin, data: { type: 'setScale', scale: 0.45 },
      })));
    });
  });
  await page.locator('#web-file-input').setInputFiles({ name: 'wide.tif', mimeType: 'image/tiff', buffer: bytes });
  await expect(page.locator('[data-resolution="detail"]')).toHaveText('1/2');
  await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
  const center = await page.locator('.pyramid-scene').evaluate(async scene => {
    await new Promise(requestAnimationFrame);
    const rect = scene.getBoundingClientRect();
    return rect.x + rect.width / 2 - document.documentElement.clientWidth / 2;
  });
  expect(Math.abs(center)).toBeLessThan(2);
});

for (const bits of [8, 16]) {
  test(`wide uint${bits} TIFF preserves the source range and zoom detail`, async ({ page }) => {
    const { wideTiff } = require('../lib/wide-tiff.js');
    const { bytes, sample } = wideTiff(bits, bits === 16, bits === 8);
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'wide.tif', mimeType: 'image/tiff', buffer: bytes });
    const scene = page.locator('.pyramid-scene');
    await expect(scene).toBeVisible();
    await expect(page.locator('[data-resolution="preview"]')).toHaveText('1/16');
    for (const [scale, label] of [[0.45, '1/2'], [0.55, '1:1'], [1, '1:1']] as const) {
      await page.evaluate(value => window.postMessage({ type: 'setScale', scale: value }, '*'), scale);
      await expect(page.locator('[data-resolution="detail"]')).toHaveText(label);
      await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
      await expect(page.locator('[data-resolution="preview"]')).toHaveCount(0);
      const box = (await scene.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2 + 5, box.y + box.height / 2 + 7);
      await expect.poll(async () => {
        const match = (await page.locator('#web-status-size').innerText()).match(/(\d+)x(\d+)\s+(\S+)/);
        return !!match && match[3] === String(sample(Number(match[1]), Number(match[2])));
      }).toBe(true);
    }
  });
}

test('one raw RGBA strip over 8 MP keeps its detail and four original samples', async ({ page }, testInfo) => {
  const { colorTiff } = require('../lib/color-tiff.js');
  const { bytes, height, sample } = colorTiff({ bits: 8, channels: 4, height: 245, stripRows: 245 });
  const path = testInfo.outputPath('single-strip.tif');
  await writeFile(path, bytes);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path);
  const scene = page.locator('.pyramid-scene');
  await expect(scene).toHaveAttribute('data-scene-height', String(height));
  await expect(page.locator('[data-resolution="preview"]')).toHaveText('1/16');
  for (const [scale, label] of [[0.19, '1/4'], [0.26, '1/2'], [0.55, '1:1'], [0.45, '1/2']] as const) {
    await page.evaluate(value => window.postMessage({ type: 'setScale', scale: value }, '*'), scale);
    await expect(page.locator('[data-resolution="detail"]')).toHaveText(label);
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
    await expect(page.locator('[data-resolution="preview"]')).toHaveCount(0);
    await expect(scene.locator('.pyramid-tile').first()).toBeVisible();
    const box = (await scene.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2 + scale * 20, box.y + box.height / 2 + 5);
    await expect.poll(async () => {
      const match = (await page.locator('#web-status-size').innerText()).match(/(\d+)x(\d+)\s+(\d+ \d+ \d+ \d+)/);
      return !!match && match[3] === [0, 1, 2, 3].map(c => sample(Number(match[1]), Number(match[2]), c)).join(' ');
    }).toBe(true);
  }
});

test('a single-column TIFF resolves detail along its long axis', async ({ page }) => {
  const { bytes, height, sample } = wideTiff(8, false, true, 1, 33209);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'column.tif', mimeType: 'image/tiff', buffer: bytes });
  await expect(page.locator('[data-resolution="preview"]')).toBeVisible();
  // Every overview is one pixel wide. Only the height distinguishes these levels.
  for (const [scale, label] of [[0.2, '1/4'], [0.26, '1/2'], [1, '1:1']] as const) {
    await page.evaluate(value => window.postMessage({ type: 'setScale', scale: value }, '*'), scale);
    await expect(page.locator('[data-resolution="detail"]')).toHaveText(label);
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
    await expect(page.locator('[data-resolution="preview"]')).toHaveCount(0);
  }
  const rows = await page.locator('canvas.pyramid-tile').evaluateAll((tiles, h) =>
    tiles.map(el => {
      const tile = el as HTMLCanvasElement;
      const y = Math.round(parseFloat(tile.style.top) * h / 100);
      return { y, red: tile.getContext('2d')!.getImageData(0, 0, 1, 1).data[0] };
    }), height);
  expect(rows.length).toBeGreaterThan(0);
  for (const { y, red } of rows) expect(red).toBe(sample(0, y));
});

/** Single strips with a stored 1/8 overview. Only one dimension changes. */
function thinPyramid(vertical: boolean) {
  const size = 66_336;
  const bytes = Buffer.alloc(512 + size + size / 8);
  bytes.write('II'); bytes.writeUInt16LE(42, 2); bytes.writeUInt32LE(8, 4);
  for (const [ifd, next, offset, length] of [[8, 256, 512, size], [256, 0, 512 + size, size / 8]]) {
    const width = vertical ? 1 : length, height = vertical ? length : 1;
    const entries = [[254, 4, next ? 0 : 1], [256, 4, width], [257, 4, height], [258, 3, 8],
      [259, 3, 1], [262, 3, 1], [273, 4, offset], [277, 3, 1], [278, 4, height], [279, 4, length]];
    bytes.writeUInt16LE(entries.length, ifd);
    entries.forEach(([tag, type, value], i) => {
      const at = ifd + 2 + i * 12;
      bytes.writeUInt16LE(tag, at); bytes.writeUInt16LE(type, at + 2);
      bytes.writeUInt32LE(1, at + 4); bytes.writeUInt32LE(value, at + 8);
    });
    bytes.writeUInt32LE(next, ifd + 2 + entries.length * 12);
    for (let i = 0; i < length; i++) bytes[offset + i] = next ? i % 251 + 1 : 255;
  }
  return { bytes, size };
}

for (const vertical of [true, false]) {
  test(`a stored TIFF overview resolves an oversized single ${vertical ? 'column' : 'row'} into drawable tiles`, async ({ page }) => {
    const { bytes, size } = thinPyramid(vertical);
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'thin.tif', mimeType: 'image/tiff', buffer: bytes });
    await expect(page.locator('[data-resolution="preview"]')).toHaveText('1/8');
    await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, '*'));
    await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1');
    const samples = await page.locator('canvas.pyramid-tile').evaluateAll((tiles, { vertical, size }) =>
      tiles.map(el => {
        const tile = el as HTMLCanvasElement;
        const start = Math.round(parseFloat(vertical ? tile.style.top : tile.style.left) * size / 100);
        const [red, , , alpha] = tile.getContext('2d')!.getImageData(0, 0, 1, 1).data;
        return { start, red, alpha };
      }), { vertical, size });
    expect(samples.length).toBeGreaterThan(0);
    for (const { start, red, alpha } of samples) {
      expect(alpha).toBe(255);
      expect(red).toBe(start % 251 + 1);
    }
  });
}

test('recovers a failed detail canvas without a second gesture', async ({ page }) => {
  const { wideTiff } = require('../lib/wide-tiff.js');
  const { bytes } = wideTiff(8);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'retry.tif', mimeType: 'image/tiff', buffer: bytes });
  await expect(page.locator('[data-resolution="preview"]')).toBeVisible();
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: Parameters<typeof original>) {
      if (this.classList.contains('pyramid-tile')) {
        HTMLCanvasElement.prototype.getContext = original;
        document.body.dataset.failedDetail = 'once';
        return null;
      }
      return original.apply(this, args);
    } as typeof original;
    window.postMessage({ type: 'setScale', scale: 1 }, '*');
  });
  await expect(page.locator('body')).toHaveAttribute('data-failed-detail', 'once');
  await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1');
  await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
  await expect.poll(() => page.evaluate(() => {
    const tiles = Array.from(document.querySelectorAll('.pyramid-tile'), tile => tile.getBoundingClientRect());
    for (let x = 1; x < window.innerWidth - 16; x += 16) {
      if (!tiles.some(tile => tile.left <= x && tile.right > x)) { return false; }
    }
    return true;
  })).toBe(true);
});

test('16-bit detail uses the source gamma range after a settings change', async ({ page }) => {
  const { wideTiff } = require('../lib/wide-tiff.js');
  const { bytes, width, height, sample } = wideTiff(16, true, false);
  await page.goto('/?host=jetbrains');
  await page.locator('#web-file-input').setInputFiles({ name: 'gamma.tif', mimeType: 'image/tiff', buffer: bytes });
  await expect(page.locator('.pyramid-scene')).toBeVisible();
  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, '*'));
  await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1');
  for (const gamma of [2.2, 1.5]) {
    await page.evaluate(value => (window as any).scientificImageHost.adjust('gamma', [1, value]), gamma);
    await expect.poll(async () => {
      const tiles = await page.locator('.pyramid-tile').evaluateAll((elements, [w, h]) =>
        elements.map(element => {
          const tile = element as HTMLCanvasElement;
          const x = Math.round(parseFloat(tile.style.left) * w / 100);
          const y = Math.round(parseFloat(tile.style.top) * h / 100);
          return { x, y, gray: tile.getContext('2d')!.getImageData(0, 0, 1, 1).data[0] };
        }), [width, height]);
      return tiles.length > 0 && tiles.every(({ x, y, gray }) =>
        gray === Math.round(255 * Math.pow(sample(x, y) / 65535, 1 / gamma)));
    }).toBe(true);
    await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1');
  }
});

// Elevation models are often int16 and too large for a canvas; uint32 values
// past 2^24 do not fit the float32 the picture is drawn from.
for (const { name, bits, format, setter, sample } of [
  { name: 'int16', bits: 16, format: 2, setter: 'setInt16', sample: (x: number, y: number) => (x % 5000) - 4000 + y },
  { name: 'uint32', bits: 32, format: 1, setter: 'setUint32', sample: (x: number, y: number) => 40_000_001 + (x % 5000) + y },
] as const) {
  test(`previews an oversized ${name} TIFF and reads its stored values`, async ({ page }) => {
    const write = (view: DataView, at: number, value: number, littleEndian: boolean) => view[setter](at, value, littleEndian);
    const { bytes, width } = wideTiff(bits, true, true, 40_000, 2000, { format, sample, write });
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: `${name}.tif`, mimeType: 'image/tiff', buffer: Buffer.from(bytes) });
    const scene = page.locator('.pyramid-scene');
    await expect(scene).toHaveAttribute('data-scene-width', String(width), { timeout: 30_000 });
    const shades = await scene.locator('.pyramid-base').evaluate((canvas: HTMLCanvasElement) => {
      const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
      copy.drawImage(canvas, 0, 0);
      return new Set(copy.getImageData(0, 0, canvas.width, 1).data).size;
    });
    expect(shades, 'the preview spans the grays between its lowest and highest value').toBeGreaterThan(100);
    const box = (await scene.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.move(box.x + box.width * 0.31, box.y + box.height * 0.5);
    const read = async () => {
      const match = (await page.locator('#web-status-size').innerText()).match(/(\d+)x(\d+)\s+(-?\d+)/);
      return match ? Number(match[3]) - sample(Number(match[1]), Number(match[2])) : NaN;
    };
    await expect.poll(read, { timeout: 15_000 }).toBe(0);
  });
}

// The preview, the zoomed tiles and the readout of one picture must agree on
// which end is white, and on the colours of classes.
for (const kind of ['white-is-zero', 'palette'] as const) {
  test(`shows an oversized ${kind} TIFF the same way at every zoom`, async ({ page }) => {
    const color = (index: number) => [index, 255 - index, index * 3 % 256];
    const { bytes, sample } = wideTiff(8, true, true, 40_000, 2000, kind === 'palette'
      ? { photometric: 3, palette: [0, 1, 2].flatMap(plane => Array.from({ length: 256 }, (_, i) => color(i)[plane] * 257)) }
      : { photometric: 0 });
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: `${kind}.tif`, mimeType: 'image/tiff', buffer: Buffer.from(bytes) });
    const scene = page.locator('.pyramid-scene');
    await expect(scene).toHaveAttribute('data-scene-width', '40000', { timeout: 30_000 });
    const pixel = (selector: string) => scene.locator(selector).first().evaluate((canvas: HTMLCanvasElement) => {
      const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
      copy.drawImage(canvas, 0, 0);
      return [...copy.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    });
    const first = sample(0, 0);
    const shown = kind === 'palette' ? color(first) : null;
    const base = await pixel('.pyramid-base');
    if (shown) { expect(base).toEqual(shown); } else { expect(base[0]).toBeGreaterThan(250); }
    await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, '*'));
    await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1', { timeout: 30_000 });
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 30_000 });
    // Compare a tile with the stored samples it covers.
    const tile = await scene.locator('.pyramid-tile').first().evaluate((canvas: HTMLCanvasElement) => {
      const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
      copy.drawImage(canvas, 0, 0);
      return { data: [...copy.getImageData(0, 0, 64, 1).data], html: canvas.outerHTML };
    });
    const box = (await scene.boundingBox())!;
    const tileBox = (await scene.locator('.pyramid-tile').first().boundingBox())!;
    const x = Math.round((tileBox.x - box.x) / box.width * 40_000), y = Math.round((tileBox.y - box.y) / box.height * 2000);
    const reds = Array.from({ length: 64 }, (_, i) => tile.data[i * 4]);
    if (kind === 'palette') {
      expect(reds).toEqual(Array.from({ length: 64 }, (_, i) => color(sample(x + i, y))[0]));
    } else {
      // Brighter where the stored value is lower.
      const stored = Array.from({ length: 64 }, (_, i) => sample(x + i, y));
      for (let i = 1; i < 64; i++) { expect(Math.sign(reds[i] - reds[i - 1])).toBe(Math.sign(stored[i - 1] - stored[i])); }
    }
  });
}
