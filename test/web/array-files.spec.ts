import { test, expect, type Page } from '@playwright/test';
const { npy, npz } = require('../lib/numpy-dataset-fixtures.cjs');
const { buildNpyRaw } = require('../lib/decoder-cases');

/** NumPy and NIfTI files that used to open as noise, not at all, or without saying what they hold. */

async function open(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/ready/);
}

function pixel(page: Page, x: number, y: number): Promise<number[]> {
  return page.evaluate(({ x, y }) => new Promise<number[]>((resolve, reject) => {
    const id = crypto.randomUUID();
    const post = (window as any).__arrayMessages as EventTarget;
    const listener = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.type !== 'automationResult' || message.id !== id) { return; }
      post.removeEventListener('message', listener);
      if (message.error) { reject(new Error(message.error)); } else { resolve(message.result.values); }
    };
    post.addEventListener('message', listener);
    window.postMessage({ type: 'automationRequest', id, operation: 'pixel', args: { x, y } }, location.origin);
  }), { x, y });
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const messages = new EventTarget();
    (window as any).__arrayMessages = messages;
    Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, set(factory) {
      Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, value: () => {
        const api = factory(); const post = api.postMessage;
        api.postMessage = (message: unknown) => {
          messages.dispatchEvent(new CustomEvent('message', { detail: message }));
          return post(message);
        };
        return api;
      } });
    } });
  });
});

/** The rows of the metadata panel's file section. */
async function facts(page: Page): Promise<Record<string, string>> {
  await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
  await page.getByText('Show Metadata Panel', { exact: true }).click();
  const panel = page.locator('.metadata-panel');
  await expect(panel).toBeVisible();
  return panel.evaluate(root => Object.fromEntries([...root.querySelectorAll('.metadata-panel-row')]
    .map(row => [...row.children].map(cell => cell.textContent!.trim()))));
}

function records(): Buffer {
  const header = "{'descr': [('depth', '<f4'), ('conf', '|u1'), ('id', '<U2')], 'fortran_order': False, 'shape': (40, 50), }";
  const body = Buffer.alloc(40 * 50 * 13);
  for (let i = 0; i < 2000; i++) { body.writeFloatLE(i / 4, i * 13); body[i * 13 + 4] = i % 200; }
  return buildNpyRaw(header, 1, body);
}

test('a record array opens on its first field and offers the others', async ({ page }) => {
  await open(page, 'records.npy', records());
  await expect.poll(() => pixel(page, 1, 2)).toEqual([25.25]);
  const field = page.locator('.dataset-overlay select');
  await expect(field.locator('option')).toHaveText(['depth  <f4', 'conf  |u1']);
  await field.selectOption('1');
  await expect.poll(() => pixel(page, 1, 2)).toEqual([101]);
  expect(await facts(page)).toMatchObject({ 'Shape': '40 × 50', 'Field': 'conf', 'Fields not shown': 'id: <U2' });
});

test('the metadata panel names every member of an archive and why one is not shown', async ({ page }) => {
  const text = buildNpyRaw("{'descr': '|O', 'fortran_order': False, 'shape': (2,), }", 1, Buffer.alloc(16));
  await open(page, 'members.npz', npz([['K', npy([3, 3])], ['labels', text], ['depth', npy([20, 30], { fortran: true })]], { compressed: true }));
  await expect.poll(() => pixel(page, 1, 1)).toEqual([31]);
  const rows = await facts(page);
  expect(rows).toMatchObject({
    'Shape': '20 × 30', 'Array': 'depth', 'Order': 'Fortran (first axis fastest)',
    'Member “K”': '3 × 3, <f4', 'Member “depth”': '20 × 30, <f4',
  });
  expect(rows['Member “labels”']).toContain('not shown: Unsupported NPY dtype |O');
});

for (const [name, shape, size] of [['points.npy', [100_000, 3], '3x100000'], ['signal.npy', [100_000], '100000x1']] as const) {
  test(`${name}, a small file longer than a canvas, opens in pieces`, async ({ page }) => {
    await open(page, name, npy([...shape]));
    await expect(page.locator('#web-status-size')).toHaveText(size);
    await expect(page.locator('.pyramid-scene .pyramid-base')).toBeAttached();
  });
}

/** A NIfTI-2 file with dimensions 5 and 6, as Connectome Workbench writes CIFTI. */
function cifti(columns: number, rows: number, value: (x: number, y: number) => number): Buffer {
  const file = Buffer.alloc(544 + columns * rows * 4);
  file.writeInt32LE(540); file.write('n+2\0\r\n\x1a\n', 4, 'latin1');
  file.writeInt16LE(16, 12); file.writeInt16LE(32, 14);
  [6, 1, 1, 1, 1, columns, rows, 1].forEach((n, i) => file.writeBigInt64LE(BigInt(n), 16 + i * 8));
  file.writeBigInt64LE(544n, 168); file.writeDoubleLE(1, 176);
  file.writeInt32LE(3006, 504);
  for (let y = 0; y < rows; y++) { for (let x = 0; x < columns; x++) { file.writeFloatLE(value(x, y), 544 + (y * columns + x) * 4); } }
  return file;
}

test('a parcellated CIFTI matrix opens as its image', async ({ page }) => {
  await open(page, 'small.pscalar.nii', cifti(12, 30, (x, y) => y * 100 + x));
  await expect.poll(() => pixel(page, 7, 20)).toEqual([2007]);
  await expect(page.locator('.dataset-overlay input[type=range]')).toHaveCount(0);
  expect(await facts(page)).toMatchObject({ 'Intent': 'dense scalars (CIFTI)' });
});

test('a dense CIFTI matrix, taller than a canvas, opens in pieces', async ({ page }) => {
  await open(page, 'dense.dscalar.nii', cifti(20, 91_282, (x, y) => y + x / 32));
  await expect(page.locator('#web-status-size')).toHaveText('20x91282');
  await expect(page.locator('.pyramid-scene .pyramid-base')).toBeAttached();
});

test('a NIfTI volume lists its geometry, scaling and description', async ({ page }) => {
  const file = Buffer.alloc(352 + 20 * 10 * 4 * 3 * 2);
  file.writeInt32LE(348);
  [4, 20, 10, 4, 3, 1, 1, 1].forEach((n, i) => file.writeInt16LE(n, 40 + i * 2));
  file.writeInt16LE(5, 68); file.writeInt16LE(4, 70); file.writeInt16LE(16, 72);
  [1, 0.7, 0.7, 2, 1.35].forEach((n, i) => file.writeFloatLE(n, 76 + i * 4));
  file.writeFloatLE(352, 108); file.writeFloatLE(0.5, 112); file.writeFloatLE(-3, 116);
  file[123] = 2 | 8; file.writeFloatLE(6, 124); file.writeFloatLE(-2, 128);
  file.write('FSL5.0', 148); file.writeInt16LE(4, 254);
  file.writeFloatLE(-0.7, 280); file.writeFloatLE(0.7, 300); file.writeFloatLE(2, 320);
  file.write('n+1\0', 344, 'latin1'); file.writeInt16LE(10, 352 + 20 * 10 * 2 * 2); // the middle slice
  await open(page, 'zstat.nii', file);
  await expect.poll(() => pixel(page, 0, 0)).toEqual([2]);
  expect(await facts(page)).toMatchObject({
    'Shape': '20 × 10 × 4 × 3', 'Voxel Size': '0.7 × 0.7 × 2 mm',
    'Axis Directions': 'LAS (x to left, y to anterior, slices to superior)', 'Transform': 'sform, MNI 152',
    'Time Step': '1.35 s', 'Scaling': 'stored value × 0.5 + -3', 'Suggested Display Range': '-2 to 6',
    'Intent': 'z score', 'Description': 'FSL5.0',
  });
});
