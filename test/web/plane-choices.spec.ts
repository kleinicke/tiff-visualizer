import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { automation, captureViewerMessages } from './viewer-automation';
import { dicomSlice } from './dicom-slice';
import { tiffStack } from './tiff-stack';

/**
 * Files that hold several planes or a map: FITS colour pictures, NetCDF maps
 * stored on their side, and the brightness range kept from plane to plane
 * (`tiffVisualizer.keepPlaneRange`).
 */

const FOLDER = 'test-samples/display-defaults';
type File = string | { name: string; mimeType: string; buffer: Buffer };
const normalization = (page: Page) => page.locator('#web-status-normalization');
const size = (page: Page) => page.locator('#web-status-size');
const slider = (page: Page) => page.locator('.dataset-overlay input[type=range]');
const entry = (page: Page, command: string) => page.locator(`[data-web-command="tiffVisualizer.${command}"]`);

async function open(page: Page, files: File | File[]) {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const picked = [files].flat().map(file => typeof file === 'string' ? `${FOLDER}/${file}` : file);
  await page.locator('#web-file-input').setInputFiles(picked as string[]);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}
async function toggle(page: Page, command: 'toggleKeepPlaneRange' | 'toggleNetcdfNorthUp') {
  await page.locator('[data-web-action="more"]').click();
  await entry(page, command).click();
  // Away from the image, where the size gives way to the readout.
  await page.mouse.move(1, 1);
}
async function step(page: Page, plane: number) {
  await slider(page).last().fill(String(plane));
  await slider(page).last().dispatchEvent('input');
}
async function fit(page: Page) {
  await normalization(page).click();
  await page.locator('select[name=autoRange]').selectOption('Fit this plane');
  await page.getByRole('button', { name: 'Apply' }).click();
}
const values = async (page: Page, x: number, y: number): Promise<number[]> =>
  (await automation(page, 'pixel', { x, y }).catch(() => ({ values: [] }))).values;
const picture = async (page: Page) => (await automation(page, 'capture').catch(() => null))?.png;
/** `[min, max]` as the status bar shows it, without its label. */
const range = async (page: Page) => (await normalization(page).textContent())!.replace(/^[^[]*/, '');
const kept = (shown: string) => `Kept range: ${shown}`;

test('three FITS planes open as one colour picture, and each colour is one step away', async ({ page }) => {
  await open(page, 'color-nebula.fits');
  const color = await values(page, 175, 130);
  expect(color).toHaveLength(3);
  const opened = await picture(page);
  const choice = page.locator('.dataset-overlay select');
  await expect(choice.locator('option')).toHaveText(['RGB', 'Red', 'Green', 'Blue']);
  for (const [plane, name] of ['Red', 'Green', 'Blue'].entries()) {
    await choice.selectOption({ label: name });
    await expect.poll(() => values(page, 175, 130)).toEqual([color[plane]]);
  }
  await choice.selectOption({ label: 'RGB' });
  await expect.poll(() => values(page, 175, 130)).toEqual(color);
  expect(await picture(page)).toBe(opened);

  // The keys shown beside the control step through the same choices, forwards and backwards.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('BracketRight');
  await expect.poll(() => values(page, 175, 130)).toEqual([color[0]]);
  await page.keyboard.press('BracketLeft');
  await expect.poll(() => values(page, 175, 130)).toEqual(color);
  await expect(choice).toHaveValue('0');
});

test('a FITS stack of times stays a stack', async ({ page }) => {
  await open(page, 'fading-star.fits');
  await expect(slider(page)).toHaveAttribute('max', '4');
  expect(await values(page, 140, 100)).toHaveLength(1);
});

test('a map stored longitude by latitude lies upright with north up, and as stored on request', async ({ page }) => {
  await open(page, 'rain-lon-by-lat.nc');
  await expect(size(page)).toHaveText('180x90');
  const upright = await picture(page);
  // 21 degrees east, 31 degrees north: row 100, column 60 in the file.
  const value = await values(page, 100, 29);
  await page.locator('body > canvas:not(.measure-overlay)').hover({ position: { x: 40, y: 40 } });
  await expect(size(page)).toHaveText(/\(lat index \d+\)/);
  // Another time step stays upright.
  await step(page, 2);
  await expect.poll(() => values(page, 100, 29)).not.toEqual(value);
  await page.mouse.move(1, 1);
  await expect(size(page)).toHaveText('180x90');
  await step(page, 0);
  await expect.poll(() => values(page, 100, 29)).toEqual(value);

  await toggle(page, 'toggleNetcdfNorthUp');
  await expect(size(page)).toHaveText('90x180');
  await expect.poll(() => values(page, 60, 100)).toEqual(value);
  // The right-click menu offers the way back.
  await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'North Up' }).click();
  await expect.poll(() => values(page, 100, 29)).toEqual(value);
  // The canvas was replaced under the pointer, so enter and leave the new one.
  await page.locator('body > canvas:not(.measure-overlay)').first().hover({ position: { x: 40, y: 40 } });
  await page.mouse.move(1, 1);
  await expect(size(page)).toHaveText('180x90');
  await expect.poll(() => picture(page)).toBe(upright);
});

test('no readout stays when the picture under the pointer is replaced', async ({ page }) => {
  await open(page, 'rain-lon-by-lat.nc');
  const canvas = page.locator('body > canvas:not(.measure-overlay)');
  await canvas.hover({ position: { x: 40, y: 40 } });
  await expect(size(page)).toHaveText(/\(lat index \d+\)/);
  // As a new plane does, in case the pointer leaves before the page hears of the new canvas.
  await canvas.evaluate(element => element.remove());
  await page.mouse.move(1, 1);
  await expect(size(page)).toHaveText('180x90');
});

test('FITS planes keep the brightness range on request, until it is fitted again', async ({ page }) => {
  await open(page, 'fading-star.fits');
  const first = (await normalization(page).textContent())!;
  expect(first).toMatch(/^zscale: /);
  await step(page, 3);
  await expect(normalization(page)).not.toHaveText(first);
  const own = (await normalization(page).textContent())!;
  const fitted = await picture(page);
  await step(page, 0);
  await expect(normalization(page)).toHaveText(first);

  await toggle(page, 'toggleKeepPlaneRange');
  await expect(normalization(page)).toHaveText(first);
  await step(page, 3);
  await expect(normalization(page)).toHaveText(first.replace('zscale', 'Kept range'));
  await step(page, 2);
  await step(page, 3);
  await expect.poll(async () => (await values(page, 140, 100))[0]).toBeLessThan(1500);
  await expect(normalization(page)).toHaveText(first.replace('zscale', 'Kept range'));
  expect(await picture(page)).not.toBe(fitted);

  await fit(page);
  await expect(normalization(page)).toHaveText(own);
  await expect.poll(() => picture(page)).toBe(fitted);
  // The next planes keep the range just fitted.
  await step(page, 0);
  await expect(normalization(page)).toHaveText(own.replace('zscale', 'Kept range'));
  await toggle(page, 'toggleKeepPlaneRange');
  await expect(normalization(page)).toHaveText(first);
});

test('TIFF pages keep the range as well; another file gets its own', async ({ page }) => {
  const ramp = (scale: number) => (x: number) => 100 + x * scale;
  const tiff = (name: string, ...scales: number[]) => ({ name, mimeType: 'image/tiff', buffer: tiffStack(scales.map(ramp)) });
  await open(page, [tiff('a.tif', 10, 40, 90), tiff('b.tif', 20, 30)]);
  // 16-bit integers open over their full range.
  await normalization(page).click();
  await page.locator('input[name=mode][value=auto]').check();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(normalization(page)).toHaveText('Auto-Norm: [100, 490]');
  await step(page, 1);
  await expect(normalization(page)).toHaveText('Auto-Norm: [100, 1660]');
  const fitted = await picture(page);
  await step(page, 0);
  await expect(normalization(page)).toHaveText('Auto-Norm: [100, 490]');

  await toggle(page, 'toggleKeepPlaneRange');
  await step(page, 1);
  await expect(normalization(page)).toHaveText(kept('[100, 490]'));
  await expect.poll(async () => (await values(page, 10, 5))[0]).toBe(500);
  expect(await picture(page)).not.toBe(fitted);
  await fit(page);
  await expect(normalization(page)).toHaveText('Auto-Norm: [100, 1660]');
  await expect.poll(() => picture(page)).toBe(fitted);
  await step(page, 2);
  await expect(normalization(page)).toHaveText(kept('[100, 1660]'));

  await page.locator('.web-image-tab-select', { hasText: 'b.tif' }).first().click();
  await expect(normalization(page)).toHaveText('Auto-Norm: [100, 880]');
  await step(page, 1);
  await expect(normalization(page)).toHaveText(kept('[100, 880]'));
});

test('the slices of a DICOM series keep the range; another series gets its own', async ({ page }) => {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dicom-range-')), 'CT_scan');
  fs.mkdirSync(folder);
  const ramp = (scale: number) => (x: number) => x * scale;
  fs.writeFileSync(path.join(folder, '1.dcm'), dicomSlice(0, ramp(10), 1));
  fs.writeFileSync(path.join(folder, '2.dcm'), dicomSlice(5, ramp(50), 2));
  fs.writeFileSync(path.join(folder, '3.dcm'), dicomSlice(10, ramp(90), 3));
  fs.writeFileSync(path.join(folder, 'scout.dcm'), dicomSlice(0, ramp(1000), 1, '1.2.3.5', 1));
  await page.addInitScript(() => localStorage.setItem('scientific-image-visualizer.keep-plane-range', 'true'));
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('[data-web-action="more"]').click();
  await expect(entry(page, 'toggleKeepPlaneRange')).toHaveText(/^✓/);
  const chooser = page.waitForEvent('filechooser');
  await entry(page, 'openDicomFolder').click();
  await (await chooser).setFiles(folder);
  const series = page.locator('.dataset-overlay select');
  await series.selectOption({ label: 'Series 2 · CT' });
  await expect(normalization(page)).toHaveText('Auto-Norm: [0, 70]');
  await step(page, 1);
  await expect(normalization(page)).toHaveText(kept('[0, 70]'));
  await expect.poll(() => values(page, 7, 0)).toEqual([350]);
  await fit(page);
  await expect(normalization(page)).toHaveText('Auto-Norm: [0, 350]');
  await step(page, 2);
  await expect(normalization(page)).toHaveText(kept('[0, 350]'));
  await series.selectOption({ label: 'Series 1 · CT' });
  await expect(normalization(page)).toHaveText('Auto-Norm: [0, 7000]');
  fs.rmSync(path.dirname(folder), { recursive: true, force: true });
});

test('the first NIfTI step keeps the selected range before host confirmation', async ({ page }) => {
  await open(page, ['brain-phantom.nii.gz', 'rain-lon-by-lat.nc']);
  const middle = await range(page);
  await page.evaluate(() => {
    const post = window.postMessage;
    window.postMessage = (...args) => {
      if (args[0]?.reason !== 'browser-keep-plane-range') {
        Reflect.apply(post, window, args);
        return;
      }
      window.postMessage = post;
      (window as any).__confirmRange = () => Reflect.apply(post, window, args);
    };
  });
  const clickRange = async (label: string) => {
    await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: label, exact: true }).click();
  };
  await clickRange('Keep Brightness Range Between Planes');
  await step(page, 10);
  await expect(normalization(page)).toHaveText(kept(middle));
  // A late confirmation must leave the new file and its display settings alone.
  await page.locator('.web-image-tab-select', { hasText: 'rain-lon' }).first().click();
  await expect(normalization(page)).toHaveText(/^Auto-Norm: /);
  const january = await range(page);
  await page.evaluate(() => (window as any).__confirmRange());
  await step(page, 2);
  await expect(normalization(page)).toHaveText(kept(january));
  await clickRange('✓ Keep Brightness Range Between Planes');
  await expect(normalization(page)).toHaveText(/^Auto-Norm: /);
});

test('NIfTI slices and NetCDF time steps keep the range', async ({ page }) => {
  await open(page, ['brain-phantom.nii.gz', 'rain-lon-by-lat.nc']);
  await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Keep Brightness Range Between Planes' }).click();
  const middle = await range(page);
  await step(page, 10);
  await expect(normalization(page)).toHaveText(kept(middle));
  await page.locator('.web-image-tab-select', { hasText: 'rain-lon' }).first().click();
  await expect(normalization(page)).toHaveText(/^Auto-Norm/);
  const january = await range(page);
  await step(page, 2);
  await expect(normalization(page)).toHaveText(kept(january));
});
