import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** NRRD, MetaImage and MRC volumes: slices, components, geometry, and reading them in pieces. */

const sample = (name: string) => readFileSync(`test-samples/volumes/${name}`);
const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;
const slider = (page: Page, axis: string) => page.locator(`.dataset-overlay [data-axis="${axis}"] input[type=range]`);

async function open(page: Page, name: string, buffer: Buffer, opens = true): Promise<string[]> {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  if (opens) { await expect(page.locator('body')).toHaveClass(/ready/); }
  return problems;
}

// value = x * 20 - y * 13 + z * 100, divided by 7 in the float32 ones.
for (const [name, label, scale, voxelSize] of [
  ['pattern_i16_gzip.nrrd', 'NRRD', 1, '0.5 × 0.5 × 2 mm'],
  ['pattern_f32_zlib.mha', 'MetaImage', 7, '0.5 × 0.75 × 2 mm'],
  ['pattern_f32.mrc', 'MRC', 7, '0.107 × 0.107 × 0.107 nm'],
] as const) {
  test(`${name} opens and steps through its slices`, async ({ page }) => {
    const problems = await open(page, name, sample(name));
    await expect(page.locator('.dataset-title-label')).toHaveText(label);
    const value = (x: number, y: number, z: number) => Math.fround((x * 20 - y * 13 + z * 100) / scale);
    expect(await pixel(page, 5, 7)).toEqual([value(5, 7, 0)]);
    await slider(page, 'Z').fill('2');
    await expect.poll(() => pixel(page, 5, 7)).toEqual([value(5, 7, 2)]);
    await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
    await page.getByText('Show Metadata Panel', { exact: true }).click();
    await expect(page.locator('.metadata-panel-row', { hasText: 'Voxel Size' })).toContainText(voxelSize);
    expect(problems).toEqual([]);
  });
}

test('a volume is recognised by its content, and inside a .gz', async ({ page }) => {
  await open(page, 'scan.nii', sample('pattern_f32.mrc'));
  await expect(page.locator('.dataset-title-label')).toHaveText('MRC');
  await open(page, 'map.mrc.gz', gzipSync(sample('pattern_f32.mrc')));
  await expect(page.locator('.dataset-title-label')).toHaveText('MRC');
  expect(await pixel(page, 31, 0)).toEqual([Math.fround(620 / 7)]);
});

test('vectors get a component control', async ({ page }) => {
  const header = 'NRRD0004\ntype: float\ndimension: 4\nsizes: 3 8 6 2\nkinds: vector domain domain domain\nendian: little\nencoding: raw\n\n';
  const samples = new Float32Array(3 * 8 * 6 * 2).map((_, i) => i);
  await open(page, 'field.nrrd', Buffer.concat([Buffer.from(header), Buffer.from(samples.buffer)]));
  expect(await pixel(page, 1, 1)).toEqual([27]);
  const component = page.locator('.dataset-overlay [data-axis="Component"] select');
  await expect(component.locator('option')).toHaveText(['x', 'y', 'z']);
  await component.selectOption('2');
  await expect.poll(() => pixel(page, 1, 1)).toEqual([29]);
});

/** value = x + 100 y + 10000 z in float32, with slices four pixels apart. */
function block(nx: number, ny: number, nz: number): Buffer {
  const header = `NRRD0004\ntype: float\ndimension: 3\nsizes: ${nx} ${ny} ${nz}\nspace: left-posterior-superior\nspace directions: (0.5,0,0) (0,0.5,0) (0,0,2)\nendian: little\nencoding: raw\n\n`;
  const samples = new Float32Array(nx * ny * nz);
  for (let i = 0; i < samples.length; i++) { samples[i] = i % nx + 100 * (Math.floor(i / nx) % ny) + 10000 * Math.floor(i / (nx * ny)); }
  return Buffer.concat([Buffer.from(header), Buffer.from(samples.buffer)]);
}

for (const [size, dims] of [['small', [60, 80, 20]], ['large raw', [320, 300, 50]]] as const) {
  test(`a ${size} volume shows coronal and sagittal slices`, async ({ page }) => {
    const [nx, ny, nz] = dims;
    const problems = await open(page, 'scan.nrrd', block(nx, ny, nz));
    const view = page.locator('.dataset-overlay [data-axis="View"] select');
    await expect(view.locator('option')).toHaveText(['Axial', 'Coronal', 'Sagittal']);
    await slider(page, 'Z').fill('7');
    await expect.poll(() => pixel(page, 5, 3)).toEqual([70305]);
    const shape = () => page.locator('body > canvas:not(.measure-overlay)').first()
      .evaluate((canvas: HTMLCanvasElement) => {
        // The proportions of the picture itself, not of the box around it.
        const { width, height } = canvas.getBoundingClientRect();
        return getComputedStyle(canvas).objectFit === 'contain' ? canvas.width / canvas.height : width / height;
      });
    await expect.poll(shape).toBeCloseTo(nx / ny, 1);

    await view.selectOption('1');
    await expect.poll(() => pixel(page, 5, 3)).toEqual([30005 + 100 * (ny / 2)]);
    await expect(slider(page, 'Z')).toHaveCount(0);
    await slider(page, 'Y').fill('9');
    await expect.poll(() => pixel(page, 5, 3)).toEqual([30905]);
    // Drawn as wide and high as it is, at any zoom.
    await expect.poll(shape).toBeCloseTo(nx / (4 * nz), 1);
    await page.evaluate(() => window.postMessage({ type: 'zoomIn' }, location.origin));
    await expect.poll(shape).toBeCloseTo(nx / (4 * nz), 1);

    await view.selectOption('2');
    await expect.poll(() => pixel(page, 5, 3)).toEqual([30500 + nx / 2]);
    await view.selectOption('0');
    await expect.poll(() => pixel(page, 5, 3)).toEqual([70305]);
    await expect.poll(shape).toBeCloseTo(nx / ny, 1);
    expect(problems).toEqual([]);
  });
}

test('a header whose samples are elsewhere names that file', async ({ page }) => {
  await open(page, 'scan.mha', Buffer.from('ObjectType = Image\nNDims = 2\nDimSize = 4 4\nElementType = MET_UCHAR\nElementDataFile = scan.raw\n'), false);
  await expect(page.locator('.image-load-error')).toContainText('scan.raw');
});

test('a large raw volume is read slice by slice', async ({ page }, testInfo) => {
  const { open: openFile } = await import('node:fs/promises');
  const path = testInfo.outputPath('large.mrc');
  const [width, height, depth] = [512, 512, 40];
  const header = Buffer.from(sample('pattern_f32.mrc').subarray(0, 1024));
  [width, height, depth].forEach((n, i) => { header.writeInt32LE(n, i * 4); header.writeInt32LE(n, 28 + i * 4); });
  const file = await openFile(path, 'w');
  try {
    await file.write(header, 0, 1024, 0);
    const slice = new Float32Array(width * height).fill(3.5);
    await file.write(Buffer.from(slice.buffer), 0, slice.byteLength, 1024 + 30 * slice.byteLength);
    await file.truncate(1024 + depth * slice.byteLength);
  } finally { await file.close(); }
  await page.addInitScript(() => {
    (window as any).__volumeBytes = [];
    const Native = window.Worker;
    window.Worker = class extends Native {
      postMessage(message: any, transfer?: any) {
        if (message?.format === 'volume-ranged') { (window as any).__volumeBytes.push(message.buffer.byteLength); }
        super.postMessage(message, transfer);
      }
    } as any;
  });
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path);
  await expect(page.locator('body')).toHaveClass(/ready/);
  await slider(page, 'Z').fill('30');
  await expect.poll(() => pixel(page, 100, 100)).toEqual([3.5]);
  const bytes: number[] = await page.evaluate(() => (window as any).__volumeBytes);
  expect(bytes.length).toBeGreaterThanOrEqual(4);
  expect(Math.max(...bytes)).toBeLessThan(width * height * 4 + 8192);
});
