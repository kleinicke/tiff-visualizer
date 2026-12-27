import { test, expect } from '@playwright/test';

// Wider than a browser canvas can be, so only an overview and regions are decoded.
const WIDTH = 40000;
const HEIGHT = 640;
const TILE = 64;

/**
 * A tiled Modified Huffman TIFF of vertical stripes, 8 white then 8 black.
 * Every tile points at the same bytes, so the file stays tiny.
 */
function stripedFaxTiff(height = HEIGHT, narrow = false): Buffer {
  // Modified Huffman codes for white 2, black 2 or white 8, black 8.
  const row = narrow ? '011111'.repeat(TILE / 4) : '10011000101'.repeat(TILE / 16);
  const bytes = row.padEnd(Math.ceil(row.length / 8) * 8, '0').match(/.{8}/g)!.map(bits => parseInt(bits, 2));
  const tile = Buffer.concat(Array<Buffer>(TILE).fill(Buffer.from(bytes)));
  const tiles = Math.ceil(WIDTH / TILE) * Math.ceil(height / TILE);

  const entries = 10;
  const offsetsAt = 8 + 2 + entries * 12 + 4;
  const countsAt = offsetsAt + tiles * 4;
  const dataAt = countsAt + tiles * 4;
  // tag, number of values, value or its position
  const tags = [[256, 1, WIDTH], [257, 1, height], [258, 1, 1], [259, 1, 2], [262, 1, 0], [277, 1, 1],
    [322, 1, TILE], [323, 1, TILE], [324, tiles, offsetsAt], [325, tiles, countsAt]];
  const head = Buffer.alloc(dataAt);
  head.write('II');
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(entries, 8);
  tags.forEach(([tag, count, value], i) => {
    const at = 10 + i * 12;
    head.writeUInt16LE(tag, at);
    head.writeUInt16LE(4, at + 2);
    head.writeUInt32LE(count, at + 4);
    head.writeUInt32LE(value, at + 8);
  });
  for (let i = 0; i < tiles; i++) {
    head.writeUInt32LE(dataAt, offsetsAt + i * 4);
    head.writeUInt32LE(tile.length, countsAt + i * 4);
  }
  return Buffer.concat([head, tile]);
}

/** The red values of the first `count` pixels of a canvas row. */
function firstPixels(canvas: HTMLCanvasElement, count: number): number[] {
  const copy = document.createElement('canvas');
  copy.width = count;
  copy.height = 1;
  const context = copy.getContext('2d')!;
  context.drawImage(canvas, 0, 0, count, 1, 0, 0, count, 1);
  const data = context.getImageData(0, 0, count, 1).data;
  return Array.from({ length: count }, (_, i) => data[i * 4]);
}

test('opens a fax scan too large for a canvas as an overview with exact regions', async ({ page }) => {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'huge-fax.tif', mimeType: 'image/tiff', buffer: stripedFaxTiff() });

  const base = page.locator('canvas.pyramid-base');
  await expect(base).toHaveAttribute('width', '5000');
  await expect(base).toHaveAttribute('height', '80');
  // Eight source pixels per overview pixel: one stripe each.
  expect(await base.evaluate(firstPixels, 4)).toEqual([255, 0, 255, 0]);
  await expect(base).toHaveAttribute('data-smoothed', 'true');

  await page.mouse.move(640, 360);
  await page.keyboard.down('Control');
  for (let i = 0; i < 25; i++) { await page.mouse.wheel(0, -200); }
  await page.keyboard.up('Control');

  const region = page.locator('canvas.pyramid-tile').first();
  await expect(region).toBeAttached();
  // Source pixels, not averages: only black and white, in runs of eight.
  const pixels = await region.evaluate(firstPixels, 64);
  expect(new Set(pixels)).toEqual(new Set([0, 255]));
  const changes = pixels.flatMap((value, i) => i && value !== pixels[i - 1] ? [i] : []);
  expect(changes.slice(1).map((at, i) => at - changes[i])).toEqual(Array(changes.length - 1).fill(8));
  await expect(base).not.toHaveAttribute('data-smoothed', 'true');
});

test('a tiled fax keeps intermediate detail when full pixels exceed the tile cache', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({
    name: 'wide-scan.tif', mimeType: 'image/tiff', buffer: stripedFaxTiff(4096),
  });
  const scene = page.locator('.pyramid-scene');
  const tiles = scene.locator('.pyramid-tile');
  await expect(page.locator('[data-resolution="preview"]')).toHaveText('1/8');
  // Just above 1/8 a 1280px window covers over 40 MP of the original.
  // Request the same view cold and again after zooming to full detail.
  for (const [scale, label, stripe] of [[0.13, '1/4', 2], [0.2501, '1/2', 4], [0.55, '1:1', 8], [0.13, '1/4', 2]] as const) {
    await page.evaluate(value => window.postMessage({ type: 'setScale', scale: value }, '*'), scale);
    await expect(page.locator('[data-resolution="detail"]')).toHaveText(label, { timeout: 15_000 });
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 15_000 });
    await expect(page.locator('[data-resolution="preview"]')).toHaveCount(0);
    const tooltip = await page.locator('.dataset-resolution').getAttribute('title');
    expect(tooltip).toContain(`Resolution: ${label === '1:1' ? 'Full' : label},`);
    expect(tooltip).toMatch(/, [1-9]\d* tiles?, each /);
    expect(tooltip).not.toMatch(/preview|overview/i);
    await expect(page.locator('.dataset-resolution')).not.toHaveAttribute('aria-label', /preview|overview/i);
    const pixels = await tiles.first().evaluate(firstPixels, 64);
    expect(pixels.map(value => value >= 128)).toEqual(pixels.map((_, x) => Math.floor(x / stripe) % 2 === 0));
    const retained = await tiles.evaluateAll(nodes => nodes.reduce((sum, node) => {
      const tile = node as HTMLCanvasElement;
      return sum + tile.width * tile.height;
    }, 0));
    expect(retained).toBeLessThanOrEqual(32_000_000);
  }

  // The final gesture just crosses the quarter-scale threshold. An
  // intervening zoom-out must not leave the badge or pixels at preview.
  await page.evaluate(async () => {
    for (const scale of [0.5, 1, 0.1, 0.25, 0.2501]) {
      window.postMessage({ type: 'setScale', scale }, '*');
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  });
  await expect(page.locator('[data-resolution="detail"]')).toHaveText('1/2', { timeout: 15_000 });
  await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
  const pixels = await tiles.first().evaluate(firstPixels, 64);
  expect(pixels.map(value => value >= 128)).toEqual(pixels.map((_, x) => Math.floor(x / 4) % 2 === 0));
  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 'fit' }, '*'));
  await expect(page.locator('[data-resolution="preview"]')).toHaveText('1/8');
  await expect(page.locator('[data-resolution="detail"]')).toHaveCount(0);
  await expect(page.locator('.dataset-resolution')).toHaveAttribute('title', /Generated preview/);
});

for (const workers of [true, false]) {
  test(`reduced fax pixels are averages and the picker reads the original (workers ${workers})`, async ({ page }) => {
    if (!workers) {
      await page.addInitScript(() => { window.Worker = class { constructor() { throw new Error('Workers disabled for fallback test'); } } as any; });
    }
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({
      name: 'thin-lines.tif', mimeType: 'image/tiff', buffer: stripedFaxTiff(320, true),
    });
    const scene = page.locator('.pyramid-scene');
    await expect(scene).toBeVisible();
    await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 0.2 }, '*'));
    await expect(page.locator('[data-resolution="detail"]')).toHaveText('1/4');
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
    const pixels = await scene.locator('.pyramid-tile').first().evaluate(firstPixels, 16);
    expect(pixels).toEqual(Array(16).fill(128));

    // Each group of four contains two white source pixels and two black.
    const box = (await scene.boundingBox())!;
    const status = page.locator('#web-status-size');
    for (const x of [560, 562, 564]) {
      await page.mouse.move(x, box.y + box.height / 2);
      await expect.poll(async () => {
        const match = (await status.innerText()).match(/(\d+)x(\d+)\s+([^\s]+)/);
        const sourceX = (x - box.x) * WIDTH / box.width;
        return match && Math.abs(Number(match[1]) - sourceX) <= 1
          && Number(match[3]) === (Number(match[1]) % 4 < 2 ? 255 : 0);
      }).toBe(true);
    }

    await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, '*'));
    await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1');
    await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
    const exact = await scene.locator('.pyramid-tile').first().evaluate(firstPixels, 8);
    expect(exact).toEqual([255, 255, 0, 0, 255, 255, 0, 0]);
  });
}

test('a pan that exposes half a source pixel loads the adjoining detail tile', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({
    name: 'fractional.tif', mimeType: 'image/tiff', buffer: stripedFaxTiff(4096, true),
  });
  await expect(page.locator('[data-resolution="preview"]')).toBeVisible();
  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 2 }, '*'));
  await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1');
  // At 2x, source pixels 512.5 through 1024.5 reach the viewport.
  // Requesting just floor(512.5) + 512 leaves a strip of preview on the right.
  await page.evaluate(() => window.scrollTo(1025, 0));
  const scene = page.locator('.pyramid-scene');
  await expect.poll(() => scene.evaluate(element => element.getBoundingClientRect().left)).toBe(-1025);
  await expect.poll(() => scene.locator('.pyramid-tile').evaluateAll(tiles =>
    tiles.some(tile => {
      const rect = tile.getBoundingClientRect();
      return rect.left < innerWidth && rect.right >= innerWidth && rect.top < innerHeight / 2 && rect.bottom >= innerHeight / 2;
    }))).toBe(true);
  await expect(page.locator('[data-resolution="detail"]')).toHaveText('1:1');
});

test('a wide viewport gets averaged 1/6 detail when 1/4 would exceed the cache', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 4920, height: 1940 });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({
    name: 'large-scan.tif', mimeType: 'image/tiff', buffer: stripedFaxTiff(14592),
  });
  await expect(page.locator('[data-resolution="preview"]')).toHaveText('1/8', { timeout: 20_000 });
  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 0.13 }, '*'));
  const detail = page.locator('[data-resolution="detail"]');
  await expect(detail).toHaveText('1/6', { timeout: 15_000 });
  await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 15_000 });
  const tiles = page.locator('.pyramid-tile');
  // Six source pixels per output sample in a repeating white-8, black-8 pattern.
  expect(await tiles.first().evaluate(firstPixels, 8)).toEqual([255, 85, 85, 255, 0, 170, 170, 0]);
  const pixels = await tiles.evaluateAll(nodes => nodes.reduce((sum, node) => {
    const tile = node as HTMLCanvasElement;
    return sum + tile.width * tile.height;
  }, 0));
  expect(pixels).toBeLessThanOrEqual(32_000_000);
  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 0.15 }, '*'));
  await expect(detail).toHaveText('1/4', { timeout: 15_000 });
});
