import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/** Written by scripts/make-camera-raw-testdata.py, which describes the scene. */
const FILE = 'test-samples/camera_raw.dng';
const BLUE = [0.02, 0.05, 0.8], RED = [0.8, 0.02, 0.02], YELLOW = [0.8, 0.7, 0.02], GREEN = [0.02, 0.6, 0.02];
/** Upright: the corners from the top left, row by row. */
const FIELDS = [BLUE, RED, YELLOW, GREEN];
const byte = (linear: number) => {
  const value = Math.min(1, linear);
  return 255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055);
};

const chosen = (page: Page) => page.locator('.dataset-overlay [data-axis="View"] select');

async function chooseSensor(page: Page) {
  await chosen(page).selectOption({ label: 'Sensor values' });
  await expect.poll(async () => (await automation(page, 'inspect')).channels).toBe(1);
  await expect(page.locator('.dataset-overlay')).not.toHaveClass(/loading/);
  // Drawn without a graphics card, the picture reaches the page a moment later.
  await expect.poll(async () => (await canvasBytes(page)).slice(0, 4).some(value => value > 0 && value < 255)).toBe(true);
}

/** Every byte on the canvas. */
const canvasBytes = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas.scale-to-fit')!;
  const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
  copy.drawImage(canvas, 0, 0);
  return [...copy.getImageData(0, 0, canvas.width, canvas.height).data];
});

/** The colours at the middle of each field. */
async function shownFields(page: Page, width: number, height: number): Promise<number[][]> {
  const bytes = await canvasBytes(page);
  return [[1, 1], [3, 1], [1, 3], [3, 3]].map(([x, y]) => {
    const at = (Math.floor(height * y / 4) * width + Math.floor(width * x / 4)) * 4;
    return bytes.slice(at, at + 3);
  });
}

function expectFields(shown: number[][], factor: number, tolerance: number) {
  FIELDS.forEach((field, index) => field.forEach((linear, channel) =>
    expect(Math.abs(shown[index][channel] - byte(linear * factor)), `field ${index}, ${shown[index]}`).toBeLessThanOrEqual(tolerance)));
}

/** Draw without the graphics card, as a computer without one does. */
const withoutGpu = (page: Page) => page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));

const debayer = (page: Page, change: Record<string, string>) => page.evaluate(change => {
  for (const [label, value] of Object.entries(change)) {
    const field = document.querySelector<HTMLSelectElement>(`.debayer-panel [aria-label="${label}"]`)!;
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }
}, change);

test('a camera raw photo opens with its embedded JPEG, turned upright, from a part of the file', async ({ page }) => {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  // Behind the picture, so that reading the sensor values would show in the count.
  const file = Buffer.concat([readFileSync(FILE), Buffer.alloc(8 << 20)]);
  let read = 0;
  await page.exposeFunction('countRead', (bytes: number) => { read += bytes; });
  await page.addInitScript(() => {
    const slice = Blob.prototype.slice;
    Blob.prototype.slice = function (...args) {
      const part = slice.apply(this, args);
      if (this instanceof File) { void (window as any).countRead(part.size); }
      return part;
    };
    const whole = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () {
      if (this instanceof File) { void (window as any).countRead(this.size); }
      return whole.apply(this);
    };
  });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'photo.dng', mimeType: 'application/octet-stream', buffer: file });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/);
  const inspect = await automation(page, 'inspect');
  expect([inspect.width, inspect.height, inspect.channels]).toEqual([96, 144, 3]);
  expectFields(await shownFields(page, 96, 144), 1, 3);
  expect(read).toBeGreaterThan(1000);
  expect(read).toBeLessThan(300_000);
  expect(problems).toEqual([]);
});

for (const gpu of [true, false]) {
  test(`sensor values load on request and show the camera's colors, ${gpu ? 'on' : 'without'} the graphics card`, async ({ page }) => {
    const problems = collectProblems(page);
    if (!gpu) { await withoutGpu(page); }
    await captureViewerMessages(page);
    await openInViewer(page, FILE);
    await chooseSensor(page);
    const inspect = await automation(page, 'inspect');
    expect([inspect.width, inspect.height, inspect.channels, inspect.sourceNumericType, inspect.typeMax]).toEqual([192, 288, 1, 'uint16', 16383]);
    // White is where the brightest hundredth begins.
    expectFields(await shownFields(page, 192, 288), 1.2495, 1);
    // The stored values stay as the sensor counted them: black level, white balance and all.
    // Upright, the first row of the mosaic is blue, green.
    expect((await automation(page, 'pixel', { x: 10, y: 10 })).values).toEqual([Math.round(512 + 0.8 * 0.625 * 15871)]);
    expect((await automation(page, 'pixel', { x: 11, y: 10 })).values).toEqual([Math.round(512 + 0.05 * 15871)]);
    await chosen(page).selectOption({ label: 'Embedded JPEG' });
    await expect.poll(async () => (await automation(page, 'inspect')).width).toBe(96);
    expect(problems).toEqual([]);
  });
}

test('the graphics card and the processor draw the same picture for every pattern and method', async ({ browser }) => {
  test.slow();
  // Noise, so that every neighbour an interpolation reads shows.
  const buffer = readFileSync(FILE);
  for (let at = 4096 + 65536, seed = 1; at < buffer.length; at += 2) {
    seed = (seed * 48271) % 2147483647;
    buffer.writeUInt16LE(seed % 16384, at);
  }
  const pages = await Promise.all([true, false].map(async gpu => {
    const page = await browser.newPage();
    if (!gpu) { await withoutGpu(page); }
    await captureViewerMessages(page);
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'noise.dng', mimeType: 'application/octet-stream', buffer });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/);
    await chooseSensor(page);
    await page.evaluate(() => window.postMessage({ type: 'toggleDebayer' }, location.origin));
    await expect(page.locator('.debayer-panel')).toBeVisible();
    // The panel starts from the photo's own values.
    await expect(page.getByLabel('Pattern')).toHaveValue('bggr');
    return page;
  }));
  for (const Pattern of ['bggr', 'grbg', 'xtrans', 'quad_rggb', 'rgbi_4x4']) {
    for (const Method of ['nearest', 'bilinear', 'malvar']) {
      const [card, processor] = await Promise.all(pages.map(async page => {
        await debayer(page, { Pattern, Method });
        await page.waitForTimeout(300);
        return canvasBytes(page);
      }));
      const off = card.filter((value, at) => Math.abs(value - processor[at]) > 1).length;
      expect(off, `${Pattern} ${Method}`).toBe(0);
      expect(new Set(card).size).toBeGreaterThan(10);
    }
  }
  await Promise.all(pages.map(page => page.close()));
});

test('the next file does not inherit the colors of a photo', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, FILE);
  await chooseSensor(page);
  // A gray picture of 16 bits, which a leftover debayer setting would color.
  const gray = Buffer.concat([Buffer.from('P5 4 4 65535\n'), Buffer.alloc(32, Buffer.from([200, 0, 20, 0]))]);
  await page.locator('#web-file-input').setInputFiles({ name: 'gray.pgm', mimeType: 'application/octet-stream', buffer: gray });
  await expect.poll(async () => (await automation(page, 'inspect')).width).toBe(4);
  const bytes = await canvasBytes(page);
  expect(bytes.every((value, at) => (at & 3) === 3 || value === bytes[at - (at & 3)])).toBe(true);
});

test('a photo without a JPEG opens with its sensor values, and a damaged one says so', async ({ page }) => {
  await captureViewerMessages(page);
  const file = readFileSync(FILE);
  file.fill(0, 4096, 4096 + 65536);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'photo.dng', mimeType: 'application/octet-stream', buffer: file });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/);
  expect((await automation(page, 'inspect')).width).toBe(192);
  expectFields(await shownFields(page, 192, 288), 1.2495, 1);
  await expect(chosen(page)).toHaveCount(0);

  await page.locator('#web-file-input').setInputFiles({ name: 'cut.dng', mimeType: 'application/octet-stream', buffer: file.subarray(0, 90_000) });
  await expect(page.locator('body')).toContainText(/Failed to load Camera raw/);
});

test('VS Code on a Mac also offers the photo as macOS develops it', async ({ page }) => {
  const png = readFileSync('test-samples/heic_reference.png').toString('base64');
  await page.addInitScript(png => {
    // Stands in for the host: it offers the converter and answers with a PNG.
    new MutationObserver((_records, observer) => {
      const meta = document.getElementById('image-preview-settings');
      if (!meta) { return; }
      meta.dataset.settings = JSON.stringify({ ...JSON.parse(meta.dataset.settings!), systemImageDecoder: true });
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
    window.addEventListener('__testViewerMessage', event => {
      const message = (event as CustomEvent).detail;
      if (message.type !== 'systemDecodeRequest') { return; }
      window.postMessage({ type: 'systemDecodeResult', id: message.id,
        ...(message.extension === 'dng' ? { bytes: Uint8Array.from(atob(png), c => c.charCodeAt(0)) } : { error: `not a photo: ${message.extension}` }) }, location.origin);
    });
  }, png);
  await captureViewerMessages(page);
  await openInViewer(page, FILE);
  await expect(chosen(page).locator('option')).toHaveText(['Embedded JPEG', 'Sensor values', 'Converted by macOS']);
  await chosen(page).selectOption({ label: 'Converted by macOS' });
  await expect.poll(async () => (await automation(page, 'inspect')).width).toBe(300);
});

test('a photo with nothing but a thumbnail opens with its sensor values', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const thumbnail = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(48, 32);
    canvas.getContext('2d')!.fillRect(0, 0, 48, 32);
    return [...new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg' })).arrayBuffer())];
  });
  const file = readFileSync(FILE);
  // The place of the JPEG in the file.
  Buffer.from(thumbnail).copy(file, 4096);
  await page.locator('#web-file-input').setInputFiles({ name: 'photo.dng', mimeType: '', buffer: file });
  await expect.poll(() => chosen(page).evaluate((select: HTMLSelectElement) => select.selectedOptions[0].text)).toBe('Sensor values');
  expect((await automation(page, 'inspect')).channels).toBe(1);
  await chosen(page).selectOption({ label: 'Embedded JPEG' });
  await expect.poll(async () => (await automation(page, 'inspect')).width).toBe(32);
});
