import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** safetensors and PyTorch files: their tensors by name, and reading large files in pieces. */

const sample = (name: string) => readFileSync(`test-samples/tensors/${name}`);
const expected = JSON.parse(sample('expected.json').toString());
const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;
const select = (page: Page, axis: string) => page.locator(`.dataset-overlay [data-axis="${axis}"] select`);

async function open(page: Page, name: string, buffer: Buffer, opens = true): Promise<string[]> {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  if (opens) { await expect(page.locator('body')).toHaveClass(/ready/); }
  return problems;
}

for (const [name, label] of [['checkpoint.pt', 'PyTorch'], ['tensors.safetensors', 'safetensors']] as const) {
  test(`${name} lists its tensors`, async ({ page }) => {
    const problems = await open(page, name, sample(name));
    await expect(page.locator('.dataset-title-label')).toHaveText(label);
    // (3, 6, 8) opens as a stack: pixel (5, 2) of its first plane is element 21.
    for (const tensor of ['image', 'bf', 'half', ...(name.endsWith('.pt') ? ['views.0'] : [])]) {
      const option = select(page, 'Array').locator('option', { hasText: new RegExp(`^${tensor.replace('.', '\\.')} `) });
      await select(page, 'Array').selectOption((await option.getAttribute('value'))!);
      // The tensor shown until then can be smaller than the pixel asked for.
      await expect.poll(() => pixel(page, 5, 2).catch(() => null)).toEqual([expected[name][tensor].values[21]]);
    }
    expect(problems).toEqual([]);
  });
}

test('MATLAB variables show rows and columns the right way round', async ({ page }) => {
  const problems = await open(page, 'variables.mat', sample('variables.mat'));
  const values = JSON.parse(sample('expected-mat.json').toString())['variables.mat'];
  await expect(page.locator('.dataset-title-label')).toHaveText('MATLAB');
  // 5 rows x 7 columns.
  expect(await pixel(page, 6, 1)).toEqual([values.depth.values[13]]);
  const choose = async (name: string) => {
    const option = select(page, 'Array').locator('option', { hasText: new RegExp(`^${name} `) });
    await select(page, 'Array').selectOption((await option.getAttribute('value'))!);
  };
  await choose('image');
  await expect.poll(() => pixel(page, 6, 1)).toEqual([0, 1, 2].map(c => values.image.values[c * 35 + 13]));
  await choose('stack');
  await page.locator('.dataset-overlay [data-axis="Axis 4"] input[type=range]').fill('3');
  await expect.poll(() => pixel(page, 6, 1)).toEqual([values.stack.values[(3 * 2 + 0) * 35 + 13]]);
  await choose('camera.K');
  await expect.poll(() => pixel(page, 2, 1)).toEqual([240]);
  expect(problems).toEqual([]);
});

test('a file from before PyTorch 1.6 says how to open it', async ({ page }) => {
  await open(page, 'before-1.6.pt', sample('before-1.6.pt'), false);
  await expect(page.locator('body')).toContainText('from before version 1.6');
});

test('a large file is read one plane at a time', async ({ page }) => {
  // Two tensors of 6 planes; samples hold 1000 t + plane.
  const [planes, height, width] = [6, 1024, 1024];
  const bytes = planes * height * width * 4;
  const tensor = (i: number) => ({ dtype: 'F32', shape: [planes, height, width], data_offsets: [i * bytes, (i + 1) * bytes] });
  const header = Buffer.from(JSON.stringify({ first: tensor(0), second: tensor(1) }));
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(header.length));
  const samples = new Float32Array(2 * planes * height * width).map((_, i) => {
    const plane = Math.floor(i / (height * width));
    return 1000 * Math.floor(plane / planes) + plane % planes;
  });
  await page.addInitScript(() => {
    (window as any).__pieces = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: any, ...rest: any[]) {
      if (message?.format === 'volume-ranged') { (window as any).__pieces.push(message.buffer.byteLength); }
      return (post as any).call(this, message, ...rest);
    };
  });
  const problems = await open(page, 'large.safetensors', Buffer.concat([length, header, Buffer.from(samples.buffer)]));
  expect(await pixel(page, 5, 2)).toEqual([0]);
  await select(page, 'Array').selectOption('1');
  await expect.poll(() => pixel(page, 5, 2)).toEqual([1000]);
  await page.locator('.dataset-overlay [data-axis="Axis 0"] input[type=range]').fill('4');
  await expect.poll(() => pixel(page, 5, 2)).toEqual([1004]);
  const pieces: number[] = await page.evaluate(() => (window as any).__pieces);
  expect(pieces.length).toBeGreaterThanOrEqual(3);
  expect(Math.max(...pieces)).toBeLessThan(height * width * 4 + 100_000);
  expect(problems).toEqual([]);
});
