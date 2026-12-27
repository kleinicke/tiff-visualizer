import { test, expect, type Page } from '@playwright/test';

import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

const FILES = 'test-samples/jpeg2000/';

test('a fourth JPEG 2000 component is a band unless the file calls it opacity', async ({ page }) => {
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, FILES + 'comps4_noalpha.jp2');
  expect(inspect.channels).toBe(4);
  expect(await alphas(page)).toEqual([255]);
});

test('a one-bit JPEG 2000 opacity shows its colours fully opaque or not at all', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, FILES + 'mixed_prec_rgb_a1.jp2');
  expect(await alphas(page)).toEqual([0, 255]);
});

test('a JPEG 2000 with many components steps through them', async ({ page }) => {
  await captureViewerMessages(page);
  const { inspect } = await openInViewer(page, FILES + 'comps5.jp2');
  expect(inspect.channels).toBe(3);
  const rgb = (await automation(page, 'pixel', { x: 20, y: 30 })).values;
  const select = page.locator('.dataset-overlay').locator('label', { hasText: /^Component\b/ }).locator('select');
  await expect(select).toHaveCount(1);
  for (const component of [2, 3]) {
    await select.selectOption({ label: String(component) });
    await expect.poll(async () => (await automation(page, 'pixel', { x: 20, y: 30 })).values).toEqual([rgb[component - 1]]);
  }
});

test('a JPEG 2000 that is cut short opens with a notice', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, FILES + 'trunc_tiles_60.j2k');
  await expect(page.getByText(/The file is cut short or damaged: \d+ of \d+ tiles are incomplete/).first()).toBeVisible();
});

/** The distinct opacities of the drawn picture. */
async function alphas(page: Page): Promise<number[]> {
  return [...new Set((await drawn(page)).filter((_, i) => i % 4 === 3))].sort((a, b) => a - b);
}

/** The darkest and the brightest value drawn in any colour. */
async function drawnRange(page: Page): Promise<number[]> {
  const colors = (await drawn(page)).filter((_, i) => i % 4 !== 3);
  return [Math.min(...colors), Math.max(...colors)];
}

/** The RGBA bytes of the drawn picture. */
async function drawn(page: Page): Promise<number[]> {
  const { png } = await automation(page, 'capture');
  return page.evaluate(async source => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + source;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, canvas.width, canvas.height).data];
  }, png);
}

// The ranges are those OpenJPEG decodes, over all colours.
for (const [file, range] of [['icc_srgb.jp2', [2, 249]], ['palette.jp2', [1, 243]], ['pil_YCbCr.jp2', [1, 247]]] as const) {
  test(`8-bit colour JPEG 2000 opens with its stored colours: ${file}`, async ({ page }) => {
    await captureViewerMessages(page);
    await openInViewer(page, FILES + file);
    const [darkest, brightest] = await drawnRange(page);
    // One level for the rounding of lossy files.
    expect(Math.abs(darkest - range[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(brightest - range[1])).toBeLessThanOrEqual(1);
  });
}

test('gray and deep JPEG 2000 opens on its own range', async ({ page }) => {
  await captureViewerMessages(page);
  // 8-bit gray, 12-bit signed, colours of 8, 12 and 5 bits.
  for (const file of ['ht_lossy_g_0.01.j2k', 'signed_12.jp2', 'mixed_prec.jp2']) {
    await openInViewer(page, FILES + file);
    expect(await drawnRange(page), file).toEqual([0, 255]);
  }
});

test('a large 8-bit colour JPEG 2000 opens with its stored colours too, one with bands does not', async ({ page }) => {
  await captureViewerMessages(page);
  await page.addInitScript(() => {
    (globalThis as any).__tiffVisualizerJp2SceneMinPixels = 1000;
    window.addEventListener('__testViewerMessage', event => {
      const { type, value } = (event as CustomEvent).detail;
      if (type === 'formatInfo') { (globalThis as any).__formatType = value.formatType; }
    });
  });
  const formatType = () => page.evaluate(() => (globalThis as any).__formatType);
  await openInViewer(page, 'test-samples/standalone_rgb8.jp2');
  await expect(page.locator('.pyramid-scene')).toHaveCount(1);
  expect(await formatType()).toBe('jp2-color');
  await openInViewer(page, 'test-samples/standalone_gray8.jp2');
  await expect(page.locator('.pyramid-scene')).toHaveCount(1);
  expect(await formatType()).toBe('jp2');
  // Bands, of which the first three are not known to be colours.
  for (const file of ['comps4_noalpha.jp2', 'comps5.jp2']) {
    await openInViewer(page, FILES + file);
    expect(await formatType(), file).toBe('jp2');
  }
});

test('a large JPEG 2000 opens reduced and measures the stored samples', async ({ page }) => {
  await captureViewerMessages(page);
  const file = 'test-samples/standalone_rgb8.jp2';
  const measured = async (region: Record<string, number>) => {
    const { rows } = await automation(page, 'region', region);
    return rows.map(({ mean, min, max }: Record<string, number>) => ({ mean, min, max }));
  };
  await openInViewer(page, file);
  const whole = await measured({ x: 8, y: 6, width: 40, height: 34 });
  expect(whole.length).toBeGreaterThan(0);

  // A committed sample stands in for a file of 50 megapixels.
  await page.addInitScript(() => { (globalThis as any).__tiffVisualizerJp2SceneMinPixels = 1000; });
  const { inspect } = await openInViewer(page, file);
  const scene = page.locator('.pyramid-scene');
  await expect(scene).toHaveAttribute('data-scene-width', '64');
  await expect(scene).toHaveAttribute('data-scene-height', '48');
  expect([inspect.width, inspect.height, inspect.fullWidth, inspect.fullHeight]).toEqual([32, 24, 64, 48]);
  expect(await measured({ x: 4, y: 3, width: 20, height: 17 })).toEqual(whole);
});

test('a georeferenced JPEG 2000 shows the map position under the pointer', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, FILES + 'geo_utm.jp2');
  const position = page.evaluate(() => new Promise<string>(resolve => {
    window.addEventListener('__testViewerMessage', event => {
      const message = (event as CustomEvent).detail;
      if (message.type === 'pixelFocus' && /E \d/.test(String(message.value))) { resolve(String(message.value)); }
    });
  }));
  const { width, height } = page.viewportSize()!;
  await page.mouse.move(width / 2, height / 2);
  await page.mouse.move(width / 2 + 3, height / 2 + 3);
  const [, x, y, east, north] = /(\d+)x(\d+).*E ([\d.]+) m, N ([\d.]+) m/.exec(await position)!.map(Number);
  expect([east, north]).toEqual([399960 + 10 * (x + 0.5), 5800020 - 10 * (y + 0.5)]);
});

test('moving on from a large JPEG 2000 ends its decode', async ({ page }) => {
  // The committed sample decodes in shares only with a lower threshold.
  await page.addInitScript(() => {
    (globalThis as any).__tiffVisualizerJp2SharesMinBytes = 0;
    const post = Worker.prototype.postMessage;
    const terminate = Worker.prototype.terminate;
    const busy = new WeakSet<Worker>();
    (globalThis as any).__ended = 0;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (message?.kind === 'jp2-blocks' && !(globalThis as any).__letThrough) { busy.add(this); return; }
      return (post as any).call(this, message, ...rest);
    };
    Worker.prototype.terminate = function (this: Worker) {
      if (busy.has(this)) { (globalThis as any).__ended++; }
      return terminate.call(this);
    };
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(FILES + 'geo_utm.jp2');
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (globalThis as any).__ended)).toBe(0);
  await page.evaluate(() => { (globalThis as any).__letThrough = true; });
  await page.locator('#web-file-input').setInputFiles('test-samples/standalone_rgb8.jp2');
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  expect(await page.evaluate(() => (globalThis as any).__ended)).toBeGreaterThan(1);
});
