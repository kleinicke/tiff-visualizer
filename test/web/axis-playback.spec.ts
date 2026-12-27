import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Playing a slider as a film, in formats that load their planes in different ways. */

const row = (page: Page, axis: string) => page.locator(`.dataset-overlay [data-axis="${axis}"]`);
const position = (page: Page, axis: string) => row(page, axis).locator('input[type=range]').inputValue().then(Number);

/** 24 slices of 40 x 30 whose voxels hold their slice number. */
function nrrd(): Buffer {
  const header = 'NRRD0004\ntype: ushort\ndimension: 3\nsizes: 40 30 24\nendian: little\nencoding: raw\n\n';
  return Buffer.concat([Buffer.from(header), Buffer.from(new Uint16Array(40 * 30 * 24).map((_, i) => Math.floor(i / 1200)).buffer)]);
}

function element(tag: number, vr: string, value: Buffer | string | number): Buffer {
  const content = typeof value === 'string' ? Buffer.from(value.length % 2 ? `${value} ` : value, 'latin1')
    : typeof value === 'number' ? Buffer.from(new Uint16Array([value]).buffer) : value;
  const long = vr === 'OW';
  const head = Buffer.alloc(long ? 12 : 8);
  head.writeUInt16LE(tag >>> 16, 0); head.writeUInt16LE(tag & 0xffff, 2); head.write(vr, 4, 'latin1');
  if (long) { head.writeUInt32LE(content.length, 8); } else { head.writeUInt16LE(content.length, 6); }
  return Buffer.concat([head, content]);
}

/** 12 frames of 16 x 16, recorded every 50 ms. */
function dicom(): Buffer {
  return Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM', 'latin1'),
    element(0x00020010, 'UI', '1.2.840.10008.1.2.1\0'), element(0x00181063, 'DS', '50'),
    element(0x00280002, 'US', 1), element(0x00280004, 'CS', 'MONOCHROME2'), element(0x00280008, 'IS', '12'),
    element(0x00280010, 'US', 16), element(0x00280011, 'US', 16), element(0x00280100, 'US', 16),
    element(0x00280101, 'US', 16), element(0x00280102, 'US', 15), element(0x00280103, 'US', 0),
    element(0x7fe00010, 'OW', Buffer.from(new Uint16Array(256 * 12).map((_, i) => i >> 8).buffer)),
  ]);
}

async function open(page: Page, name: string, buffer: Buffer): Promise<string[]> {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/ready/);
  return problems;
}

test('slices play as a film until the slider is moved', async ({ page }) => {
  const problems = await open(page, 'scan.nrrd', nrrd());
  await row(page, 'Z').getByRole('button', { name: 'Play Z' }).click();
  await expect.poll(() => position(page, 'Z')).toBeGreaterThan(2);
  await expect(row(page, 'Z').getByLabel('Playback speed')).toHaveValue('10');
  await row(page, 'Z').getByLabel('Playback speed').selectOption('30');
  // Past the last slice it starts again.
  const positions: number[] = [];
  await expect.poll(async () => {
    positions.push(await position(page, 'Z'));
    return positions.some((value, i) => i > 0 && value < positions[i - 1]);
  }, { intervals: [50] }).toBe(true);
  await row(page, 'Z').getByRole('button', { name: 'Pause Z' }).click();
  await page.waitForTimeout(200);
  const stopped = await position(page, 'Z');
  expect((await automation(page, 'pixel', { x: 3, y: 3 })).values).toEqual([stopped]);
  await page.waitForTimeout(300);
  expect(await position(page, 'Z')).toBe(stopped);

  await row(page, 'Z').getByRole('button', { name: 'Play Z' }).click();
  await page.waitForTimeout(250);
  await row(page, 'Z').locator('input[type=range]').fill('20');
  await expect(row(page, 'Z').getByRole('button', { name: 'Play Z' })).toBeVisible();
  await expect.poll(() => position(page, 'Z')).toBe(20);
  expect(problems).toEqual([]);
});

test('DICOM frames play at the speed they were recorded', async ({ page }) => {
  const problems = await open(page, 'film.dcm', dicom());
  const frames = page.locator('.dataset-overlay .dataset-axis').first();
  await frames.getByRole('button', { name: /^Play/ }).click();
  await expect(frames.getByLabel('Playback speed')).toHaveValue('20');
  await expect.poll(() => frames.locator('input[type=range]').inputValue().then(Number)).toBeGreaterThan(3);
  await frames.getByRole('button', { name: /^Pause/ }).click();
  expect(problems).toEqual([]);
});

for (const name of ['synthetic-stack-nc4.nc', 'synthetic-cube.fits', 'synthetic-stack.czi', '../lzma_i32_pages.tif']) {
  test(`${name.replace('../', '')} keeps playing through its loads`, async ({ page }) => {
    const problems = await open(page, name.replace('../', ''), readFileSync(join(__dirname, '../../test-samples/scientific', name)));
    // Channel sliders come first in some formats; any slider will do.
    const axis = page.locator('.dataset-overlay .dataset-axis').first();
    await axis.getByRole('button', { name: /^Play/ }).click();
    const seen = new Set<string>();
    let turned = 0;
    let last = -1;
    await expect.poll(async () => {
      const value = await axis.locator('input[type=range]').inputValue();
      seen.add(value);
      if (Number(value) < last) { turned++; }
      last = Number(value);
      return turned > 1 && seen.size > 1;
    }, { intervals: [40] }).toBe(true);
    await expect(axis.getByRole('button', { name: /^Pause/ })).toBeVisible();
    await axis.getByRole('button', { name: /^Pause/ }).click();
    expect(problems).toEqual([]);
  });
}
