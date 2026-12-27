import { test, expect, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';

const sample = (name: string) => join(process.cwd(), 'test-samples', 'contents', name);

async function open(page: Page, ...names: string[]): Promise<void> {
  await page.goto('/');
  await page.setInputFiles('#web-file-input', names.map(sample));
}
/** Open files that hold a picture, with the Metadata panel. */
async function openListed(page: Page, ...names: string[]): Promise<void> {
  await open(page, ...names);
  await expect(page.locator('.container.ready')).toBeVisible();
  await page.evaluate(() => window.postMessage({ type: 'toggleMetadata' }, location.origin));
  await expect(page.locator('.metadata-contents .tag-tree-action').first()).toBeVisible();
}
const entry = (page: Page, name: string): Locator =>
  page.locator('.metadata-contents .metadata-panel-row', { has: page.locator('.metadata-panel-row-name').getByText(name, { exact: true }) }).first();
const windowOf = (page: Page): Locator => page.locator('.content-window');
const cells = (row: Locator): Promise<string[]> => row.locator('.content-cell').allInnerTexts();

/** Where the page shows a position of the picture. */
async function onScreen(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(([px, py]) => {
    const canvas = document.querySelector<HTMLCanvasElement>('body > canvas.scale-to-fit')!;
    const rect = canvas.getBoundingClientRect();
    return { x: rect.left + px / canvas.width * rect.width, y: rect.top + py / canvas.height * rect.height };
  }, [x, y]);
}

test('a FITS file lists its image and tables, and its catalog is marked in the image', async ({ page }) => {
  await openListed(page, 'catalog.fits');
  await expect(entry(page, 'Primary')).toHaveAttribute('aria-current', 'true');
  await expect(entry(page, 'SOURCES')).toContainText('40 rows × 8 columns');
  await entry(page, 'SOURCES').click();

  const window = windowOf(page);
  await expect(window.locator('.content-row').first()).toContainText('17.501146');
  await expect(window.locator('.content-note')).toHaveText('40 of 40 rows are in the picture');
  await expect(window.locator('.content-check input')).toBeChecked();

  // A click on an object in the picture selects its row. The first is drawn at 17.5, 14.2 counted from 1, from the bottom.
  const star = await onScreen(page, 17, 160 - 13.7);
  const covered = await window.boundingBox();
  if (covered && star.x > covered.x && star.x < covered.x + covered.width && star.y > covered.y) {
    await page.locator('.content-window-header').hover();
    await page.mouse.down();
    await page.mouse.move(covered.x + covered.width / 2 + 120, 90, { steps: 4 });
    await page.mouse.up();
  }
  await page.mouse.click(star.x, star.y);
  await expect(window.locator('.content-row.content-selected')).toHaveAttribute('aria-rowindex', '2');

  // The sky positions of the same rows are the same places.
  await window.getByLabel('How positions are counted').selectOption('sky');
  await window.getByLabel('Horizontal position').selectOption({ label: 'RA' });
  await window.getByLabel('Vertical position').selectOption({ label: 'DEC' });
  await expect(window.locator('.content-note')).toHaveText('40 of 40 rows are in the picture');

  // The keyboard moves the selection.
  await window.locator('.content-table').press('ArrowDown');
  await expect(window.locator('.content-row.content-selected')).toHaveAttribute('aria-rowindex', '3');
  await window.locator('.content-check input').uncheck();
  await expect(window.locator('.content-note')).toHaveCount(0);
});

test('a column is drawn as a curve, over another column or for the array in a row', async ({ page }) => {
  await openListed(page, 'catalog.fits');
  await entry(page, 'SPECTRUM').click();
  const window = windowOf(page);
  // A curve opens as one, over its positions.
  await expect(window.locator('.curve-title')).toContainText('Value (Jy)');
  await expect(window.locator('.curve-over')).toHaveText('Position (Angstrom)');
  const plot = window.locator('.curve-plot');
  const box = (await plot.boundingBox())!;
  await plot.hover({ position: { x: 1, y: 40 } });
  await expect(window.locator('.curve-readout')).toContainText('at Position 4000, row 1');
  await plot.click({ position: { x: box.width - 1, y: 40 } });
  await expect(window.locator('.content-row.content-selected .content-number')).toHaveText('300');

  await entry(page, 'SOURCES').click();
  await window.locator('select').first().selectOption({ label: 'CURVE' });
  await window.locator('.content-row').nth(1).click();
  await expect(window.locator('.curve-title')).toContainText('CURVE, row 2');
});

test('an HDF5 file lists its groups, reads its texts and follows its links', async ({ page }) => {
  await openListed(page, 'mixed.h5', 'linked.h5');
  await expect(entry(page, 'detector')).toHaveAttribute('aria-current', 'true');

  // A JSON text is a tree, or indented text.
  await entry(page, 'config').click();
  const window = windowOf(page);
  await expect(window.locator('.tag-tree-row', { hasText: 'exposure' })).toContainText('0.5');
  await window.getByRole('button', { name: 'Text', exact: true }).click();
  await expect(window.locator('.content-text')).toContainText('"exposure": 0.5');
  await window.getByRole('searchbox').fill('gain');
  await expect(window.locator('.content-text')).toHaveText(/^\d+: +"gain": null,?$/);

  // Equally long columns beside each other are one table.
  await entry(page, 'Columns as one table').click();
  await expect(window.locator('.content-row').first()).toContainText('step 0');
  expect(await cells(window.locator('.content-row').first())).toEqual(['0', '100', 'step 0']);
  await window.getByRole('button', { name: /^Close/ }).click();
  await expect(window).toBeHidden();

  // Another image of the file.
  await entry(page, 'mask').click();
  await expect(entry(page, 'mask')).toHaveAttribute('aria-current', 'true');

  // A linked file that is open is shown; one that is not is asked for.
  const chooser = page.waitForEvent('filechooser');
  await entry(page, 'gone').click();
  await chooser;
  await entry(page, 'frames').click();
  await expect(page.locator('.web-image-tab-select[aria-selected="true"], .web-image-tab.active')).toContainText('linked.h5');
});

test('a file without an image shows what it holds instead of an error', async ({ page }) => {
  await open(page, 'report.dcm');
  await expect(page.locator('.image-load-error p')).toHaveText('There is no image in this file. What it holds is listed in the Metadata panel.');
  await expect(windowOf(page).locator('.content-text')).toContainText('Finding: Small nodule, left lung');
  // Its header is there too.
  await expect(page.locator('.metadata-panel').first()).toContainText('Phantom^One');

  await page.setInputFiles('#web-file-input', [sample('table-only.fits')]);
  await expect(windowOf(page).locator('.content-row').first()).toContainText('star 1');
  // The panel opened for these files and closes with them.
  await page.setInputFiles('#web-file-input', [sample('catalog.fits')]);
  await expect(page.locator('body.ready > canvas.scale-to-fit')).toBeVisible();
  await expect(windowOf(page)).toBeHidden();
  await expect(page.locator('.metadata-contents')).toHaveCount(0);
});

test('a document inside a DICOM file is saved as a file', async ({ page }) => {
  await open(page, 'document.dcm');
  const download = page.waitForEvent('download');
  await entry(page, 'Letter').click();
  expect((await download).suggestedFilename()).toBe('Letter.pdf');
});

test('the XML of an OME-TIFF opens as a tree', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('#web-file-input', [join(process.cwd(), 'test-samples', 'ome_3ch_z.ome.tif')]);
  await expect(page.locator('.container.ready')).toBeVisible();
  await page.evaluate(() => window.postMessage({ type: 'toggleMetadata' }, location.origin));
  await page.getByRole('button', { name: 'Read ImageDescription', exact: true }).click();
  await expect(windowOf(page).locator('.tag-tree-row', { hasText: 'DimensionOrder' }).last()).toContainText('XYCZT');
});

test('an ordinary image loads nothing for its contents', async ({ page }) => {
  const loaded: string[] = [];
  page.on('request', request => loaded.push(new URL(request.url()).pathname));
  await open(page, 'catalog.fits');
  await expect(page.locator('.container.ready')).toBeVisible();
  await page.waitForTimeout(500);
  expect(loaded.filter(path => /file-contents|codec-wasm/.test(path))).toEqual([]);
});
