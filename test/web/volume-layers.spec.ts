import { test, expect, type Page } from '@playwright/test';
import { gzipSync } from 'node:zlib';

/** A float32 NIfTI-1 volume; `at(x, y, z, t)` gives each voxel. */
function volume(dims: number[], at: (x: number, y: number, z: number, t: number) => number): Buffer {
  const [nx, ny, nz, nt = 1] = dims;
  const b = Buffer.alloc(352 + nx * ny * nz * nt * 4);
  b.writeInt32LE(348, 0);
  b.writeInt16LE(dims.length, 40);
  dims.forEach((size, i) => { b.writeInt16LE(size, 42 + i * 2); b.writeFloatLE(1, 80 + i * 4); });
  b.writeInt16LE(16, 70); b.writeInt16LE(32, 72);
  b.writeFloatLE(352, 108); b.write('n+1\0', 344, 'latin1');
  let p = 352;
  for (let t = 0; t < nt; t++) for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    b.writeFloatLE(at(x, y, z, t), p); p += 4;
  }
  return b;
}

/** A float32 C-order .npy stack of shape (z, y, x). */
function stack(shape: number[], at: (x: number, y: number, z: number) => number): Buffer {
  const header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${shape.join(', ')}), }`;
  const padded = header.padEnd(Math.ceil((header.length + 11) / 64) * 64 - 11) + '\n';
  const head = Buffer.alloc(10);
  head.write('\x93NUMPY\x01\x00', 'latin1'); head.writeUInt16LE(padded.length, 8);
  const values = new Float32Array(shape[0] * shape[1] * shape[2]);
  let p = 0;
  for (let z = 0; z < shape[0]; z++) for (let y = 0; y < shape[1]; y++) for (let x = 0; x < shape[2]; x++) values[p++] = at(x, y, z);
  return Buffer.concat([head, Buffer.from(padded, 'latin1'), Buffer.from(values.buffer)]);
}

/** The column that is bright in every row of the shown image, or -1. */
async function brightColumn(page: Page): Promise<number> {
  return page.evaluate(() => {
    const source = [...document.querySelectorAll('canvas')].find(canvas => canvas.width === 6 && canvas.height === 4 && canvas.isConnected);
    if (!source) return -1;
    const copy = document.createElement('canvas');
    copy.width = 6; copy.height = 4;
    const context = copy.getContext('2d')!;
    context.drawImage(source, 0, 0);
    const { data } = context.getImageData(0, 0, 6, 4);
    const bright = [0, 1, 2, 3, 4, 5].filter(x => [0, 1, 2, 3].every(y => data[(y * 6 + x) * 4] > 200));
    return bright.length === 1 ? bright[0] : -1;
  });
}

async function open(page: Page, name: string, buffer: Buffer, layer = false): Promise<void> {
  const input = page.locator('#web-file-input');
  if (layer) await input.evaluate((element: HTMLInputElement) => { element.dataset.mode = 'layers'; });
  await input.setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
}

const step = (page: Page, axis: string, value: string) => page.locator(`.dataset-overlay [data-axis="${axis}"] input[type=range]`).evaluate(
  (element: HTMLInputElement, next: string) => { element.value = next; element.dispatchEvent(new Event('input', { bubbles: true })); }, value);

for (const compressed of [false, true]) {
  test(`a ${compressed ? '.nii.gz' : '.nii'} mask lies over its scan and follows the slice`, async ({ page }) => {
    await page.goto('/');
    await open(page, 'scan.nii', volume([6, 4, 5, 2], (x, y) => x + y));
    await expect(page.locator('.dataset-overlay [data-axis="Z"]')).toBeVisible();
    await step(page, 'Z', '2');
    // The mask has no time axis: it follows Z and ignores T.
    const mask = volume([6, 4, 5], (x, _y, z) => (x === z ? 1 : 0));
    await open(page, compressed ? 'mask.nii.gz' : 'mask.nii', compressed ? gzipSync(mask) : mask, true);
    await expect(page.locator('.layers-panel .layer-row')).toHaveCount(2);
    await expect.poll(() => brightColumn(page)).toBe(2);
    await step(page, 'Z', '4');
    await expect.poll(() => brightColumn(page)).toBe(4);
    await step(page, 'T', '1');
    await step(page, 'Z', '1');
    await expect.poll(() => brightColumn(page)).toBe(1);
  });
}

test('a mask follows its scan into a coronal view', async ({ page }) => {
  await page.goto('/');
  await open(page, 'scan.nii', volume([6, 5, 4], x => x));
  await expect(page.locator('.dataset-overlay [data-axis="Z"]')).toBeVisible();
  await open(page, 'mask.nii', volume([6, 5, 4], (x, y) => (x === y ? 1 : 0)), true);
  await expect(page.locator('.layers-panel .layer-row')).toHaveCount(2);
  await page.locator('.dataset-overlay [data-axis="View"] select').selectOption('1');
  await expect.poll(() => brightColumn(page)).toBe(2);
  await step(page, 'Y', '3');
  await expect.poll(() => brightColumn(page)).toBe(3);
});

test('a mask without a transform turns with its scan', async ({ page }) => {
  await page.goto('/');
  const scan = volume([4, 6, 5], x => x);
  // Indices grow to the back, top and right: sagittal slices stored on their side.
  scan.writeInt16LE(1, 254);
  [0, 0, 1, 0, -1, 0, 0, 0, 0, 1, 0, 0].forEach((value, i) => scan.writeFloatLE(value, 280 + i * 4));
  await open(page, 'scan.nii', scan);
  await expect(page.locator('.dataset-overlay [data-axis="Z"]')).toBeVisible();
  await page.locator('.dataset-overlay [data-axis="Turn"] select').selectOption('0');
  await open(page, 'mask.nii', volume([4, 6, 5], (_x, y) => (y === 1 ? 1 : 0)), true);
  await expect(page.locator('.layers-panel .layer-row')).toHaveCount(2);
  const brightRow = () => page.evaluate(() => {
    const source = [...document.querySelectorAll('canvas')].find(canvas => canvas.width === 4 && canvas.height === 6 && canvas.isConnected);
    if (!source) return -1;
    const copy = document.createElement('canvas');
    copy.width = 4; copy.height = 6;
    const context = copy.getContext('2d')!;
    context.drawImage(source, 0, 0);
    const { data } = context.getImageData(0, 0, 4, 6);
    return [0, 1, 2, 3, 4, 5].findIndex(y => [0, 1, 2, 3].every(x => data[(y * 4 + x) * 4] > 200));
  });
  await expect.poll(brightRow).toBe(1);
  await page.locator('.dataset-overlay [data-axis="Turn"] select').selectOption('1');
  await expect.poll(brightRow).toBe(4);
});

test('a volume with another number of slices stays on its first slice', async ({ page }) => {
  await page.goto('/');
  await open(page, 'scan.nii', volume([6, 4, 5], (x, y) => x + y));
  await step(page, 'Z', '2');
  await open(page, 'other.nii', volume([6, 4, 3], (x, _y, z) => (x === z ? 1 : 0)), true);
  await expect.poll(() => brightColumn(page)).toBe(0);
});

test('a NumPy mask stack follows the slice of its image stack', async ({ page }) => {
  await page.goto('/');
  await open(page, 'scan.npy', stack([5, 4, 6], (x, y) => x + y));
  await expect(page.locator('.dataset-overlay [data-axis="Axis 0"]')).toBeVisible();
  await open(page, 'mask.npy', stack([5, 4, 6], (x, _y, z) => (x === z ? 1 : 0)), true);
  await expect.poll(() => brightColumn(page)).toBe(0);
  await step(page, 'Axis 0', '3');
  await expect.poll(() => brightColumn(page)).toBe(3);
});
