import { test, expect, type Page } from '@playwright/test';
import { automation, captureViewerMessages } from './viewer-automation';
import { CASES, capturedPixel, closeTo } from '../display-defaults-common.cjs';

/**
 * The display defaults behind switches (docs/experiments.md). Each sample keeps
 * today's picture with its switch off, changes at once when it is turned on,
 * and returns to exactly the same picture when it is turned off again.
 */

const FOLDER = 'test-samples/display-defaults';
const normalization = (page: Page) => page.locator('#web-status-normalization');

async function open(page: Page, files: string | string[], query = '') {
  await captureViewerMessages(page);
  await page.goto(`/${query}`);
  await page.locator('input[type=file]').first().setInputFiles(files);
  await expect(page.locator('#web-status-size')).toHaveText(/\d+x\d+/);
}
async function flip(page: Page, key: string) {
  await page.evaluate(() => (document.querySelector('[data-web-action="experiments"]') as HTMLElement).click());
  await page.locator(`.web-experiments-dialog input[name=${key}]`).click();
  await page.keyboard.press('Escape');
}
async function expectPixel(page: Page, x: number, y: number, colour: number[]) {
  await expect.poll(async () => {
    // A switch that changes the decoding reloads the image, so there may be none yet.
    const capture = await automation(page, 'capture').catch(() => null);
    if (!capture) return 'no image yet';
    const actual = capturedPixel(capture.png, x, y);
    return closeTo(actual, colour) ? 'as expected' : `shows ${actual}, expected ${colour}`;
  }).toBe('as expected');
}
const value = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values[0];

for (const { file, key, x, y, off, on } of CASES) {
  test(`${key} on ${file.slice(FOLDER.length + 1)}`, async ({ page }) => {
    await open(page, file);
    await expectPixel(page, x, y, off);
    const before = (await automation(page, 'capture')).png;
    await flip(page, key);
    await expectPixel(page, x, y, on);
    await flip(page, key);
    await expect.poll(async () => (await automation(page, 'capture').catch(() => null))?.png === before).toBe(true);
  });
}

test('every switch on: each sample opens with its own default straight away', async ({ page }) => {
  await open(page, CASES.map(({ file }) => file), '?experiments=all');
  for (const { file, x, y, on } of CASES) {
    const name = file.split('/').pop()!;
    await page.locator('.web-image-tab-select', { hasText: name }).first().click();
    await expect(page.locator('#web-status-size')).toHaveText(/\d+x\d+/);
    await expectPixel(page, x, y, on);
  }
});

test('a DICOM file offers its other windows and the full range', async ({ page }) => {
  await open(page, `${FOLDER}/ct-series/slice-2.dcm`, '?experiments=dicomFileWindow');
  await expect(normalization(page)).toHaveText('Soft tissue 40/400: [-160, 239]');
  const pick = async (label: string) => {
    await normalization(page).click();
    await page.locator('select[name=autoRange]').selectOption(label);
    await page.getByRole('button', { name: 'Apply' }).click();
  };
  await pick('Lung -600/1500');
  await expect(normalization(page)).toHaveText(/^Lung -600\/1500/);
  await expectPixel(page, 224, 240, [216, 216, 216]);
  await pick('Full range');
  await expectPixel(page, 160, 160, [77, 77, 77]);
  // The samples themselves never change.
  expect(await value(page, 160, 160)).toBe(158);
});

test('a map turned north up reads the same values as one stored north first', async ({ page, browser }) => {
  await open(page, `${FOLDER}/temperature-south-first.nc`);
  const [top, bottom] = [await value(page, 30, 10), await value(page, 30, 79)];
  await flip(page, 'netcdfNorthUp');
  await expect.poll(() => value(page, 30, 10)).toBe(bottom);
  expect(await value(page, 30, 79)).toBe(top);
  const control = await browser.newPage();
  await open(control, `${FOLDER}/temperature-north-first.nc`);
  expect(await value(control, 30, 10)).toBe(bottom);
  await control.close();
});
