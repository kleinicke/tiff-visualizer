import { test, expect, type Page } from '@playwright/test';
import { automation, captureViewerMessages } from './viewer-automation';

/**
 * Four switches of docs/experiments.md for files that hold several planes or a
 * map: fitsColor, netcdfMapAxes, holdPlaneRange and fitsCoordinates. Each is
 * checked off, turned on while the file is open, and off again.
 */

const FOLDER = 'test-samples/display-defaults';
const normalization = (page: Page) => page.locator('#web-status-normalization');
const size = (page: Page) => page.locator('#web-status-size');
const slider = (page: Page) => page.locator('.dataset-overlay input[type=range]');

async function open(page: Page, file: string, query = '') {
  await captureViewerMessages(page);
  await page.goto(`/${query}`);
  await page.locator('input[type=file]').first().setInputFiles(file.includes('/') ? file : `${FOLDER}/${file}`);
  await expect(size(page)).toHaveText(/\d+x\d+/);
}
async function flip(page: Page, key: string) {
  await page.evaluate(() => (document.querySelector('[data-web-action="experiments"]') as HTMLElement).click());
  await page.locator(`.web-experiments-dialog input[name=${key}]`).click();
  await page.keyboard.press('Escape');
  // Away from the image, where the size gives way to the readout.
  await page.mouse.move(1, 1);
}
async function step(page: Page, plane: number) {
  await slider(page).fill(String(plane));
  await slider(page).dispatchEvent('input');
}
const values = async (page: Page, x: number, y: number): Promise<number[]> =>
  (await automation(page, 'pixel', { x, y }).catch(() => ({ values: [] }))).values;
const picture = async (page: Page) => (await automation(page, 'capture').catch(() => null))?.png;

test('fitsColor: three planes are one colour picture with each colour still at hand', async ({ page }) => {
  await open(page, 'color-nebula.fits');
  await expect(slider(page)).toHaveCount(1);
  const red = await values(page, 175, 130);
  expect(red).toHaveLength(1);
  const before = await picture(page);
  await flip(page, 'fitsColor');
  await expect.poll(async () => (await values(page, 175, 130)).length).toBe(3);
  expect((await values(page, 175, 130))[0]).toBe(red[0]);
  const choice = page.locator('.dataset-overlay select');
  await expect(choice.locator('option')).toHaveText(['RGB', 'Red', 'Green', 'Blue']);
  const [, green] = await values(page, 175, 130);
  await choice.selectOption({ label: 'Green' });
  await expect.poll(() => values(page, 175, 130)).toEqual([green]);
  await flip(page, 'fitsColor');
  await expect.poll(() => picture(page)).toBe(before);
});

test('fitsColor: a stack of frequencies or times stays a stack', async ({ page }) => {
  await open(page, 'fading-star.fits', '?experiments=fitsColor');
  await expect(slider(page)).toHaveAttribute('max', '4');
  expect(await values(page, 140, 100)).toHaveLength(1);
});

test('netcdfMapAxes: a longitude by latitude map lies upright, also with north up', async ({ page }) => {
  await open(page, 'rain-lon-by-lat.nc');
  await expect(size(page)).toHaveText('90x180');
  const before = await picture(page);
  // Stored row 100 (21 degrees east), column 60 (31 degrees north).
  const stored = await values(page, 60, 100);
  await flip(page, 'netcdfMapAxes');
  await expect(size(page)).toHaveText('180x90');
  await expect.poll(() => values(page, 100, 60)).toEqual(stored);
  await flip(page, 'netcdfNorthUp');
  await expect.poll(() => values(page, 100, 29)).toEqual(stored);
  await flip(page, 'netcdfMapAxes');
  await expect(size(page)).toHaveText('90x180');
  await flip(page, 'netcdfNorthUp');
  await expect.poll(() => picture(page)).toBe(before);
});

test('netcdfMapAxes: a map stored latitude by longitude is not touched', async ({ page }) => {
  await open(page, 'temperature-south-first.nc');
  const before = await picture(page);
  await flip(page, 'netcdfMapAxes');
  await expect.poll(() => picture(page)).toBe(before);
});

test('holdPlaneRange: planes keep the range until it is fitted again', async ({ page }) => {
  await open(page, 'fading-star.fits');
  const first = await normalization(page).textContent();
  expect(first).toMatch(/^Auto-Norm/);
  await step(page, 3);
  await expect(normalization(page)).not.toHaveText(first!);
  const own = await normalization(page).textContent();
  const fitted = await picture(page);
  await step(page, 0);
  await expect(normalization(page)).toHaveText(first!);

  await flip(page, 'holdPlaneRange');
  await step(page, 3);
  const held = first!.replace('Auto-Norm', 'Held range');
  await expect(normalization(page)).toHaveText(held);
  await step(page, 2);
  await step(page, 3);
  await expect.poll(async () => (await values(page, 140, 100))[0]).toBeLessThan(1500);
  await expect(normalization(page)).toHaveText(held);
  expect(await picture(page)).not.toBe(fitted);

  await normalization(page).click();
  await page.locator('select[name=autoRange]').selectOption('Fit this plane');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(normalization(page)).toHaveText(own!);
  await expect.poll(() => picture(page)).toBe(fitted);
  // The next planes keep the range just fitted.
  await step(page, 0);
  await expect(normalization(page)).toHaveText(own!.replace('Auto-Norm', 'Held range'));
  await flip(page, 'holdPlaneRange');
  await expect(normalization(page)).toHaveText(first!);
});

test('holdPlaneRange: a volume keeps its range, another variable gets its own', async ({ page }) => {
  await open(page, 'brain-phantom.nii.gz', '?experiments=holdPlaneRange,niftiMiddleSlice');
  const middle = await normalization(page).textContent();
  await step(page, 10);
  await expect(normalization(page)).toHaveText(middle!.replace('Auto-Norm', 'Held range'));
  await open(page, 'rain-lon-by-lat.nc', '?experiments=holdPlaneRange');
  const january = await normalization(page).textContent();
  await step(page, 2);
  await expect(normalization(page)).toHaveText(january!.replace('Auto-Norm', 'Held range'));
});

test('fitsCoordinates: the readout names the position DS9 shows', async ({ page }) => {
  await open(page, 'galaxy-and-stars.fits');
  const image = (await page.locator('canvas:visible').first().boundingBox())!;
  const pixel = page.locator('#web-status-size');
  await page.mouse.move(image.x + image.width / 2, image.y + image.height / 2);
  await expect(pixel).toHaveText(/^\d+x\d+ [\d.]+ adu$/);
  await flip(page, 'fitsCoordinates');
  await page.mouse.move(image.x + image.width / 2 + 5, image.y + image.height / 2);
  await expect(pixel).toHaveText(/\(FITS \d+,\d+\)/);
  const [, x, y, fx, fy] = (await pixel.textContent())!.match(/(\d+)x(\d+) \(FITS (\d+),(\d+)\)/)!.map(Number);
  expect([fx, fy]).toEqual([x + 1, 400 - y]);
});
