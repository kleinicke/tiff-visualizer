import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Views of a tensor that show all of its channels together. */

function npy(shape: number[], values: Float32Array): Buffer {
  let header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${shape.join(', ')}), }`;
  header = header.padEnd(Math.ceil((header.length + 11) / 64) * 64 - 11) + '\n';
  const head = Buffer.from('\x93NUMPY\x01\x00\0\0', 'latin1');
  head.writeUInt16LE(header.length, 8);
  return Buffer.concat([head, Buffer.from(header), Buffer.from(values.buffer)]);
}

async function open(page: Page, buffer: Buffer): Promise<string[]> {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'tensor.npy', mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/ready/);
  return problems;
}

const channels = (page: Page) => page.locator('.dataset-overlay').locator('label', { hasText: /^Channels\b/ }).locator('select');
const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;

test('class scores are shown as the winning class and as a grid', async ({ page }) => {
  // Five classes of 48 x 32 pixels; class c wins where x % 5 === c.
  const scores = new Float32Array(5 * 32 * 48).map((_, i) => (i % 48) % 5 === Math.floor(i / 1536) ? 0.75 : 0.05);
  const problems = await open(page, npy([5, 32, 48], scores));
  await expect(channels(page)).toHaveValue('0');
  expect(await pixel(page, 0, 0)).toEqual([0.75]);
  await channels(page).selectOption({ label: 'Index of the largest (argmax)' });
  await expect.poll(() => pixel(page, 13, 7)).toEqual([3]);
  await channels(page).selectOption({ label: 'Largest value' });
  await expect.poll(() => pixel(page, 13, 7)).toEqual([0.75]);

  await channels(page).selectOption({ label: 'All side by side' });
  // Two tiles across and three down; the sixth holds nothing.
  await expect(page.locator('#web-status-size')).toContainText('96x96');
  await expect.poll(() => pixel(page, 48 + 1, 32 + 0)).toEqual([0.05000000074505806]);
  expect(await pixel(page, 48 + 3, 32 + 0)).toEqual([0.75]);

  await channels(page).selectOption({ label: 'One at a time' });
  await expect(page.locator('#web-status-size')).toContainText('48x32');
  expect(problems).toEqual([]);
});

test('optical flow is shown as colours, magnitude and angle', async ({ page }, testInfo) => {
  // Vectors that point away from the middle.
  const size = 64;
  const flow = new Float32Array(2 * size * size).map((_, i) => {
    const at = i % (size * size);
    return (i < size * size ? at % size : Math.floor(at / size)) - size / 2;
  });
  const problems = await open(page, npy([2, size, size], flow));
  await channels(page).selectOption({ label: 'Flow as colors' });
  await expect.poll(() => pixel(page, 32, 32)).toEqual([255, 255, 255]);
  await page.screenshot({ path: testInfo.outputPath('flow.png') });
  await channels(page).selectOption({ label: 'Flow magnitude' });
  await expect.poll(() => pixel(page, 35, 36)).toEqual([5]);
  await channels(page).selectOption({ label: 'Flow angle (radians)' });
  await expect.poll(() => pixel(page, 31, 32)).toEqual([Math.fround(Math.PI)]);
  expect(problems).toEqual([]);
});
