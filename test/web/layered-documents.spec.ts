import { expect, test } from '@playwright/test';
import { writePsd } from 'ag-psd';
import { unzipSync, zipSync } from 'fflate';
import fs from 'node:fs';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Documents saved without a flattened image, and the composed view of one that has it. */

function psdWithoutComposite(): Uint8Array {
  const [width, height] = [24, 16];
  const plain = (rgba: number[]) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).map((_, i) => rgba[i % 4]) });
  return new Uint8Array(writePsd({
    width, height, imageData: plain([255, 255, 255, 255]),
    imageResources: { versionInfo: { hasRealMergedData: false, writerName: '', readerName: '', fileVersion: 1 } },
    children: [
      { name: 'Base', left: 0, top: 0, imageData: plain([200, 100, 40, 255]) },
      { name: 'Shade', left: 0, top: 0, blendMode: 'multiply', imageData: plain([128, 128, 128, 255]) },
    ],
  } as any));
}

function withoutMerged(file: string): Uint8Array {
  const files = unzipSync(fs.readFileSync(file));
  delete files['mergedimage.png'];
  return zipSync(files);
}

const pixel = async (page: any, x: number, y: number): Promise<number[]> =>
  (await automation(page, 'pixel', { x, y })).values.slice(0, 3);

async function open(page: any, name: string, bytes: Uint8Array) {
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}

test('a PSD without a saved composite is composed from its layers', async ({ page }) => {
  const problems = collectProblems(page);
  await open(page, 'layers-only.psd', psdWithoutComposite());
  expect(await pixel(page, 3, 3)).toEqual([100, 50, 20]);
  await expect(page.locator('.layered-preview-label')).toHaveText('PSD · reconstructed preview');
  await page.getByRole('button', { name: 'Open Layers' }).dispatchEvent('click');
  await expect(page.locator('.layers-panel .layer-name')).toHaveText(['Shade', 'Base']);
  expect(problems).toEqual([]);
});

test('an OpenRaster file without a merged image shows its layers at full size', async ({ page }) => {
  const file = 'test-samples/e2e/pattern.ora';
  await open(page, 'pattern.ora', fs.readFileSync(file));
  const whole = await automation(page, 'inspect');
  const expected = [await pixel(page, 5, 5), await pixel(page, whole.width - 5, whole.height - 5)];
  await open(page, 'unmerged.ora', withoutMerged(file));
  const composed = await automation(page, 'inspect');
  expect([composed.width, composed.height]).toEqual([whole.width, whole.height]);
  const actual = [await pixel(page, 5, 5), await pixel(page, whole.width - 5, whole.height - 5)];
  for (const [i, values] of actual.entries()) values.forEach((value: number, c: number) => expect(Math.abs(value - expected[i][c])).toBeLessThanOrEqual(1));
});

test('an OpenRaster file composes its layers when asked and compares them', async ({ page }) => {
  await open(page, 'pattern.ora', fs.readFileSync('test-samples/e2e/pattern.ora'));
  await page.getByRole('button', { name: 'Reconstructed' }).dispatchEvent('click');
  await expect(page.locator('.layered-preview-fidelity')).toHaveText('matches the saved image');
  await expect(page.getByRole('button', { name: 'Reconstructed' })).toHaveAttribute('aria-pressed', 'true');
});
