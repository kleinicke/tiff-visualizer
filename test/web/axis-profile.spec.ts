import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Plotting an ROI along a slider, in files that load their planes in different ways. */

/** 40 x 30 x 6 slices at 9 time points; voxels hold 100 t + 10 z. */
function volume(): Buffer {
  const header = 'NRRD0004\ntype: ushort\ndimension: 4\nsizes: 40 30 6 9\nkinds: domain domain domain time\nendian: little\nencoding: raw\n\n';
  const samples = new Uint16Array(40 * 30 * 6 * 9).map((_, i) => { const plane = Math.floor(i / 1200); return 100 * Math.floor(plane / 6) + 10 * (plane % 6); });
  return Buffer.concat([Buffer.from(header), Buffer.from(samples.buffer)]);
}

async function open(page: Page, name: string, buffer: Buffer): Promise<string[]> {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.addInitScript(() => {
    (window as any).__savedTexts = [];
    window.addEventListener('__testViewerMessage', event => {
      const message = (event as CustomEvent).detail;
      if (message.type === 'measureSaveText') { (window as any).__savedTexts.push(message); }
    });
  });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/ready/);
  return problems;
}

async function drawRectangle(page: Page): Promise<void> {
  await page.evaluate(() => window.postMessage({ type: 'toggleMeasure' }, '*'));
  await page.locator('.measure-tool', { hasText: /^Rect/ }).first().click();
  const box = (await page.locator('body > canvas:not(.measure-overlay)').first().boundingBox())!;
  const at = (x: number, y: number) => [box.x + box.width * x, box.y + box.height * y] as const;
  await page.mouse.move(...at(0.2, 0.5)); await page.mouse.down(); await page.mouse.move(...at(0.5, 0.9), { steps: 3 }); await page.mouse.up();
}

async function exported(page: Page): Promise<{ fileName: string; rows: string[][] }> {
  await page.getByRole('button', { name: 'Export plot as CSV' }).click();
  const saved = await page.evaluate(() => (window as any).__savedTexts.at(-1));
  return { fileName: saved.fileName, rows: saved.content.trim().split('\n').map((line: string) => line.split(',')) };
}

test('an ROI is plotted along time and slices', async ({ page }, testInfo) => {
  const problems = await open(page, 'run.nrrd', volume());
  const slider = (axis: string) => page.locator(`.dataset-overlay [data-axis="${axis}"] input[type=range]`);
  await slider('Z').fill('2');
  await slider('T').fill('4');
  await expect.poll(async () => (await automation(page, 'pixel', { x: 1, y: 1 })).values).toEqual([420]);
  await drawRectangle(page);

  await page.getByRole('button', { name: 'Plot along T' }).click();
  const time = await exported(page);
  expect(time.fileName).toMatch(/-along-T\.csv$/);
  expect(time.rows).toEqual([['T', 'mean', 'min', 'max'],
    ...Array.from({ length: 9 }, (_, t) => [t + 1, 100 * t + 20, 100 * t + 20, 100 * t + 20].map(String))]);
  // Back where it was, and a click on the plot goes to the end.
  await expect(slider('T')).toHaveValue('4');
  await expect.poll(async () => (await automation(page, 'pixel', { x: 1, y: 1 })).values).toEqual([420]);
  await page.screenshot({ path: testInfo.outputPath('plot.png') });
  const plot = page.locator('.measure-axis-profile');
  await plot.click({ position: { x: (await plot.boundingBox())!.width - 6, y: 30 } });
  await expect(slider('T')).toHaveValue('8');

  await page.getByRole('button', { name: 'Plot along Z' }).click();
  expect((await exported(page)).rows.slice(1).map(row => row[1])).toEqual([800, 810, 820, 830, 840, 850].map(String));
  expect(problems).toEqual([]);
});

for (const [name, positions] of [['synthetic-stack-nc4.nc', 5], ['synthetic-cube.fits', 0], ['../lzma_i32_pages.tif', 0]] as const) {
  test(`an ROI is plotted along ${name.replace('../', '')}`, async ({ page }) => {
    const problems = await open(page, name.replace('../', ''), readFileSync(join(__dirname, '../../test-samples/scientific', name)));
    await drawRectangle(page);
    const button = page.getByRole('button', { name: /^Plot along/ }).first();
    const row = page.locator('.dataset-overlay .dataset-axis').first();
    const size = Number(await row.locator('input[type=range]').getAttribute('max')) + 1;
    if (positions) { expect(size).toBe(positions); }
    await button.click();
    const { rows } = await exported(page);
    expect(rows).toHaveLength(size + 1);
    // Each value is what the measurement table says at that position.
    for (const position of [size - 1, 0]) {
      await row.locator('input[type=range]').fill(String(position));
      await expect.poll(async () => (await automation(page, 'measurements')).rows[0].mean).toBeCloseTo(Number(rows[position + 1][1]), 6);
    }
    expect(problems).toEqual([]);
  });
}
