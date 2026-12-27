import { test, expect, type Page } from '@playwright/test';
import { automation, captureViewerMessages } from './viewer-automation';
import { CASES, capturedPixel, closeTo } from '../display-defaults-common.cjs';

/** FITS on its zscale range, NetCDF maps north up, NIfTI on the middle slice. */

const FOLDER = 'test-samples/display-defaults';
const normalization = (page: Page) => page.locator('#web-status-normalization');

async function open(page: Page, files: string | string[]) {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(files);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}
async function expectLevel(page: Page, x: number, y: number, level: number) {
  await expect.poll(async () => {
    // While another file loads there may be no image to capture.
    const capture = await automation(page, 'capture').catch(() => null);
    if (!capture) return 'no image yet';
    const actual = capturedPixel(capture.png, x, y);
    return closeTo(actual, level) ? 'as expected' : `shows ${actual}, expected ${level}`;
  }).toBe('as expected');
}
const value = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values[0];
const northUpEntry = (page: Page) => page.locator('[data-web-command="tiffVisualizer.toggleNetcdfNorthUp"]');
async function toggleNorthUp(page: Page) {
  await page.locator('[data-web-action="more"]').click();
  await northUpEntry(page).click();
}

test('each file opens with its own default, also after another one', async ({ page }) => {
  await open(page, CASES.map(({ file }) => file));
  for (const { file, x, y, level } of [...CASES, ...CASES]) {
    await page.locator('.web-image-tab-select', { hasText: file.split('/').pop()! }).first().click();
    await expectLevel(page, x, y, level);
  }
});

test('a FITS image offers its full range beside zscale', async ({ page }) => {
  await open(page, `${FOLDER}/galaxy-and-stars.fits`);
  await expect(normalization(page)).toHaveText(/^zscale: \[/);
  const stored = await value(page, 250, 200);
  await normalization(page).click();
  await page.locator('select[name=autoRange]').selectOption('Full range');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(normalization(page)).toHaveText(/^Full range: \[/);
  await expectLevel(page, 250, 200, 1);
  expect(await value(page, 250, 200)).toBe(stored);
});

test('the north up setting turns the open map, names the stored row and stays', async ({ page, browser }) => {
  const south = `${FOLDER}/temperature-south-first.nc`;
  const [, { x, y, level, storedOrder }] = CASES;
  await open(page, south);
  await expectLevel(page, x, y, level);
  const turned = await value(page, 30, 10);
  await page.locator('body > canvas:not(.measure-overlay)').hover({ position: { x: 40, y: 40 } });
  await expect(page.locator('#web-status-size')).toHaveText(/\(stored row \d+\)/);
  const control = await browser.newPage();
  await open(control, `${FOLDER}/temperature-north-first.nc`);
  expect(await value(control, 30, 10)).toBe(turned);
  await control.close();

  await toggleNorthUp(page);
  await expectLevel(page, x, y, storedOrder);
  await expect.poll(() => value(page, 30, 79)).toBe(turned);

  await open(page, south);
  await expectLevel(page, x, y, storedOrder);
  await page.locator('[data-web-action="more"]').click();
  await expect(northUpEntry(page)).toHaveText('North up for NetCDF maps');
  await northUpEntry(page).click();
  await expectLevel(page, x, y, level);
});

test('a map seen in stored order is turned when it comes back from the cache', async ({ page }) => {
  await open(page, [`${FOLDER}/temperature-south-first.nc`, `${FOLDER}/galaxy-and-stars.fits`]);
  const tabs = page.locator('.web-image-tab-select');
  const [, { x, y, level, storedOrder }] = CASES;
  await tabs.nth(0).click();
  await expectLevel(page, x, y, level);
  await tabs.nth(1).click();
  await expectLevel(page, 250, 200, 116);
  await toggleNorthUp(page);
  await tabs.nth(0).click();
  await expectLevel(page, x, y, storedOrder);
});

test('a volume keeps a slice picked by hand and is centered in the view', async ({ page }) => {
  await open(page, `${FOLDER}/brain-phantom.nii.gz`);
  await expectLevel(page, 36, 44, 235);
  const box = await page.locator('body > canvas:not(.measure-overlay)').boundingBox();
  const view = page.viewportSize()!;
  expect(Math.abs(box!.x + box!.width / 2 - view.width / 2)).toBeLessThan(12);
  expect(box!.height).toBeGreaterThan(view.height * 0.6);
  await page.locator('.dataset-overlay input[type=range]').first().fill('0');
  await expectLevel(page, 36, 44, 0);
});
