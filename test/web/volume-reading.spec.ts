import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Reading volumes one after another: the slice, the way it lies, and colors for labels. */

/** An int16 NIfTI-1 volume, value = x + 10 y + 100 z, whose indices grow to the right, front and top. */
function nifti([nx, ny, nz]: number[], { add = 0, intent = 0 } = {}): Buffer {
  const b = Buffer.alloc(352 + nx * ny * nz * 2);
  b.writeInt32LE(348, 0);
  [3, nx, ny, nz, 1, 1, 1, 1].forEach((size, i) => b.writeInt16LE(size, 40 + i * 2));
  [1, 1, 1, 2].forEach((size, i) => b.writeFloatLE(size, 76 + i * 4));
  b.writeInt16LE(intent, 68); b.writeInt16LE(4, 70); b.writeInt16LE(16, 72);
  b.writeFloatLE(352, 108); b.writeUInt8(2, 123);
  b.writeInt16LE(1, 254);
  [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0].forEach((value, i) => b.writeFloatLE(value, 280 + i * 4));
  b.write('n+1\0', 344, 'latin1');
  for (let i = 0; i < nx * ny * nz; i++) {
    b.writeInt16LE(add + i % nx + 10 * (Math.floor(i / nx) % ny) + 100 * Math.floor(i / (nx * ny)), 352 + i * 2);
  }
  return b;
}

const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;
const slider = (page: Page, axis: string) => page.locator(`.dataset-overlay [data-axis="${axis}"] input[type=range]`);
const choice = (page: Page, axis: string) => page.locator(`.dataset-overlay [data-axis="${axis}"] select`);

async function open(page: Page, files: Record<string, Buffer>): Promise<string[]> {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(Object.entries(files).map(([name, buffer]) => ({ name, mimeType: 'application/octet-stream', buffer })));
  await expect(page.locator('body')).toHaveClass(/ready/);
  return problems;
}
const show = (page: Page, name: string) => page.locator('.web-image-tab-select', { hasText: name }).click();

test('stepping to a volume of the same shape keeps the slice', async ({ page }) => {
  const size = [6, 5, 9];
  const problems = await open(page, { 't1.nii': nifti(size), 't2.nii': nifti(size, { add: 5000 }), 'other.nii': nifti([6, 5, 8]) });
  await show(page, 't1.nii');
  await expect.poll(() => pixel(page, 1, 2)).toEqual([421]);
  await slider(page, 'Z').fill('7');
  await expect.poll(() => pixel(page, 1, 2)).toEqual([721]);
  await show(page, 't2.nii');
  await expect.poll(() => pixel(page, 1, 2)).toEqual([5721]);
  await expect(slider(page, 'Z')).toHaveValue('7');
  // The same in another view, and where the axial view was left.
  await choice(page, 'View').selectOption('1');
  await slider(page, 'Y').fill('4');
  await expect.poll(() => pixel(page, 1, 0)).toEqual([5041]);
  await show(page, 't1.nii');
  await expect.poll(() => pixel(page, 1, 0)).toEqual([41]);
  await choice(page, 'View').selectOption('0');
  await expect.poll(() => pixel(page, 1, 2)).toEqual([721]);
  // Another shape opens on its own middle slice.
  await show(page, 'other.nii');
  await expect.poll(() => pixel(page, 1, 2)).toEqual([421]);
  expect(problems).toEqual([]);
});

test('slices turn as brain viewers show them, for the next file too', async ({ page }) => {
  const problems = await open(page, { 'a.nii': nifti([6, 5, 9]), 'b.nii': nifti([7, 5, 4]) });
  await show(page, 'a.nii');
  await expect(choice(page, 'Turn').locator('option')).toHaveText(['As stored', 'Radiological', 'Neurological']);
  await expect(choice(page, 'Turn')).toHaveValue('0');
  await expect.poll(() => pixel(page, 0, 0)).toEqual([400]);
  await choice(page, 'Turn').selectOption('1');
  // The patient's left front corner is at the top right.
  await expect.poll(() => pixel(page, 5, 0)).toEqual([440]);
  // The readout names the stored voxel under the pointer.
  const box = (await page.locator('body > canvas:not(.measure-overlay)').first().boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.99, box.y + box.height * 0.01);
  await expect(page.locator('#web-status-size')).toContainText(/0x4 .*440/);
  await choice(page, 'Turn').selectOption('2');
  await expect.poll(() => pixel(page, 5, 0)).toEqual([445]);
  await show(page, 'b.nii');
  await expect.poll(() => pixel(page, 6, 0)).toEqual([246]);
  await choice(page, 'Turn').selectOption('0');
  await expect.poll(() => pixel(page, 0, 0)).toEqual([200]);
  expect(problems).toEqual([]);
});

test('a file that says it holds labels opens in label colors, others stay gray', async ({ page }) => {
  const size = [6, 5, 3];
  const problems = await open(page, { 'scan.nii': nifti(size), 'atlas.nii': nifti(size, { intent: 1002 }) });
  const colored = () => page.evaluate(() => {
    const source = document.querySelector('body > canvas:not(.measure-overlay)') as HTMLCanvasElement;
    const copy = document.createElement('canvas');
    copy.width = source.width; copy.height = source.height;
    const context = copy.getContext('2d')!;
    context.drawImage(source, 0, 0);
    const { data } = context.getImageData(0, 0, copy.width, copy.height);
    return data.some((value, i) => i % 4 === 0 && (Math.abs(value - data[i + 1]) > 8 || Math.abs(value - data[i + 2]) > 8));
  });
  await show(page, 'atlas.nii');
  await expect.poll(colored).toBe(true);
  await show(page, 'scan.nii');
  await expect.poll(() => pixel(page, 0, 0)).toEqual([100]);
  await expect.poll(colored).toBe(false);
  await show(page, 'atlas.nii');
  await expect.poll(colored).toBe(true);
  await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
  await page.getByText('Remove Colormap', { exact: true }).click();
  await expect.poll(colored).toBe(false);
  await slider(page, 'Z').fill('2');
  await expect.poll(() => pixel(page, 0, 0)).toEqual([200]);
  expect(await colored()).toBe(false);
  expect(problems).toEqual([]);
});
