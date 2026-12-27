import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';
import { dicomImage, element } from './dicom-file';

/** Letters at the edges of a slice: which side of the patient lies there. */

/** A NIfTI-1 volume of 60 x 50 x 40 whose indices grow in the directions of `code`; '' says nothing. */
function nifti(code: string): Buffer {
  const size = [60, 50, 40];
  const b = Buffer.alloc(352 + 60 * 50 * 40);
  b.writeInt32LE(348, 0);
  [3, ...size, 1, 1, 1, 1].forEach((n, i) => b.writeInt16LE(n, 40 + i * 2));
  [1, 1, 1, 1].forEach((n, i) => b.writeFloatLE(n, 76 + i * 4));
  b.writeInt16LE(2, 70); b.writeInt16LE(8, 72); b.writeFloatLE(352, 108);
  if (code) { b.writeInt16LE(1, 254); }
  [...code].forEach((side, column) => {
    const row = ['LR', 'PA', 'IS'].findIndex(ends => ends.includes(side));
    b.writeFloatLE('RAS'.includes(side) ? 1 : -1, 280 + 4 * (4 * row + column));
  });
  b.write('n+1\0', 344, 'latin1');
  b.fill(100, 352);
  b[352] = 0;
  return b;
}
const directions = (text: string) => ({ before: [element(0x0020, 0x0037, 'DS', text)] });

const letters = (page: Page) => page.locator('.patient-sides-overlay');
/** Left, right, top, bottom. */
const sides = (page: Page) => letters(page).locator('span').allTextContents();
const image = (page: Page) => page.locator('body > canvas:not(.measure-overlay)').first();
const choice = (page: Page, axis: string) => page.locator(`.dataset-overlay [data-axis="${axis}"] select`);
const show = (page: Page, name: string) => page.locator('.web-image-tab-select', { hasText: name }).click();
async function menu(page: Page, entry: string): Promise<void> {
  await image(page).click({ button: 'right' });
  await page.getByText(entry, { exact: true }).click();
}
async function open(page: Page, files: Record<string, Buffer>): Promise<string[]> {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(Object.entries(files).map(([name, buffer]) => ({ name, mimeType: 'application/octet-stream', buffer })));
  await expect(page.locator('body')).toHaveClass(/ready/);
  return problems;
}

test('letters follow the view and the turn of a volume', async ({ page }) => {
  const problems = await open(page, { 'scan.nii': nifti('LAS'), 'silent.nii': nifti('') });
  await show(page, 'scan.nii');
  await expect(letters(page)).toBeVisible();
  expect(await sides(page)).toEqual(['R', 'L', 'P', 'A']);
  // The controls for slices lie over the top of the image, not over its letter.
  const gap = async () => (await letters(page).locator('[data-edge=top]').boundingBox())!.y
    - Math.max(...await page.locator('.dataset-overlay').evaluateAll(panels => panels.map(panel => panel.getBoundingClientRect().bottom)));
  await expect.poll(gap).toBeGreaterThanOrEqual(0);
  await choice(page, 'Turn').selectOption('1');
  await expect.poll(() => sides(page)).toEqual(['R', 'L', 'A', 'P']);
  await choice(page, 'Turn').selectOption('2');
  await expect.poll(() => sides(page)).toEqual(['L', 'R', 'A', 'P']);
  await choice(page, 'View').selectOption({ label: 'Sagittal' });
  await expect.poll(() => sides(page)).toEqual(['P', 'A', 'S', 'I']);
  // Zoomed far in, they stay within the window.
  for (let i = 0; i < 8; i++) { await page.evaluate(() => window.postMessage({ type: 'zoomIn' }, location.origin)); }
  await expect.poll(async () => (await image(page).boundingBox())!.height).toBeGreaterThan(1500);
  for (const letter of await letters(page).locator('span').all()) { await expect(letter).toBeInViewport({ ratio: 1 }); }
  // A file that does not say how the patient lies gets none.
  await show(page, 'silent.nii');
  await expect(letters(page)).toBeHidden();
  await image(page).click({ button: 'right' });
  await expect(page.getByText('Orientation Letters')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('DICOM slices and radiographs carry letters, which can be hidden for all files', async ({ page }) => {
  const problems = await open(page, {
    'axial.dcm': dicomImage(500, directions('1\\0\\0\\0\\1\\0')),
    'coronal.dcm': dicomImage(500, directions('1\\0\\0\\0\\0\\-1')),
    'chest.dcm': dicomImage(700, { before: [element(0x0020, 0x0020, 'CS', 'L\\F')] }),
    'broken.dcm': dicomImage(500, directions('0\\0\\0\\0\\0\\0')),
  });
  await show(page, 'axial.dcm');
  await expect(letters(page)).toBeVisible();
  expect(await sides(page)).toEqual(['R', 'L', 'A', 'P']);
  await show(page, 'coronal.dcm');
  await expect.poll(() => sides(page)).toEqual(['R', 'L', 'H', 'F']);
  await menu(page, 'Hide Orientation Letters');
  await expect(letters(page)).toBeHidden();
  await show(page, 'chest.dcm');
  // The menu closes when the next image arrives.
  await expect.poll(async () => (await automation(page, 'pixel', { x: 5, y: 5 })).values).toEqual([700]);
  await expect(letters(page)).toBeHidden();
  await menu(page, 'Show Orientation Letters');
  await expect(letters(page)).toBeVisible();
  expect(await sides(page)).toEqual(['R', 'L', 'H', 'F']);
  await show(page, 'broken.dcm');
  await expect(letters(page)).toBeHidden();
  expect(problems).toEqual([]);
});

test('a mask that lies like its scan keeps the letters, another one hides them', async ({ page }) => {
  const problems = await open(page, { 'scan.nii': nifti('RAS') });
  await expect(letters(page)).toBeVisible();
  const addLayer = async (name: string, buffer: Buffer) => {
    const input = page.locator('#web-file-input');
    await input.evaluate((element: HTMLInputElement) => { element.dataset.mode = 'layers'; });
    await input.setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  };
  const rows = page.locator('.layers-panel .layer-row');
  await addLayer('mask.nii', nifti('RAS'));
  await expect(rows).toHaveCount(2);
  await expect(letters(page)).toBeVisible();
  await addLayer('flipped.nii', nifti('LAS'));
  await expect(rows).toHaveCount(3);
  await expect(letters(page)).toBeHidden();
  expect(problems).toEqual([]);
});

test('color DICOM pictures open as recorded', async ({ page }) => {
  const problems = await open(page, { 'endoscope.dcm': dicomImage([90, 40, 30]) });
  await expect(page.locator('body')).toHaveClass(/ready/);
  const drawn = () => image(page).evaluate((canvas: HTMLCanvasElement) => {
    const copy = document.createElement('canvas');
    copy.width = copy.height = 1;
    const ctx = copy.getContext('2d')!;
    ctx.drawImage(canvas, 5, 5, 1, 1, 0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  });
  await expect.poll(drawn).toEqual([90, 40, 30, 255]);
  expect((await automation(page, 'pixel', { x: 5, y: 5 })).values).toEqual([90, 40, 30]);
  expect(problems).toEqual([]);
});
