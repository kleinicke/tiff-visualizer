import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';
import { dicomImage, element, us } from './dicom-file';

/** Notes and marks in DICOM overlay planes: over the image, off until asked for. */

/** An image of value 500, with a plane that draws a 10 x 4 block at (20, 5). */
function dicom(name?: string): Buffer {
  const [columns, rows] = [40, 30];
  const bits = Buffer.alloc(Math.ceil(columns * rows / 8));
  for (let y = 5; y < 9; y++) for (let x = 20; x < 30; x++) { const i = y * columns + x; bits[i >> 3] |= 1 << (i & 7); }
  return dicomImage(500, { extra: name === undefined ? [] : [
    element(0x6000, 0x0010, 'US', us(rows)), element(0x6000, 0x0011, 'US', us(columns)),
    element(0x6000, 0x0022, 'LO', name), element(0x6000, 0x0040, 'CS', 'G'),
    element(0x6000, 0x0050, 'SS', Buffer.concat([us(1), us(1)])),
    element(0x6000, 0x0100, 'US', us(1)), element(0x6000, 0x0102, 'US', us(0)),
    element(0x6000, 0x3000, 'OW', bits),
  ] });
}

const image = (page: Page) => page.locator('body > canvas:not(.measure-overlay)').first();
const notes = (page: Page) => page.locator('.image-notes-overlay');
const menu = async (page: Page, entry: string | RegExp) => {
  await image(page).click({ button: 'right' });
  await page.getByText(entry, { exact: true }).click();
};

test('notes stored in a DICOM file are drawn over it on request', async ({ page }) => {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles([['a.dcm', 'Tumor'], ['b.dcm', undefined], ['c.dcm', 'Marker']].map(([name, note]) =>
    ({ name: name!, mimeType: 'application/dicom', buffer: dicom(note) })));
  const show = (name: string) => page.locator('.web-image-tab-select', { hasText: name }).click();
  await show('a.dcm');
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect(notes(page)).toBeHidden();
  await menu(page, 'Show Notes and Marks (Tumor)');
  await expect(notes(page)).toBeVisible();
  // Exactly the drawn block, over the image at any zoom.
  const drawn = await notes(page).locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    const at = [...Array(data.length / 4).keys()].filter(i => data[i * 4 + 3] > 0);
    return { size: [canvas.width, canvas.height], count: at.length, first: at[0], last: at[at.length - 1] };
  });
  expect(drawn).toEqual({ size: [40, 30], count: 40, first: 5 * 40 + 20, last: 8 * 40 + 29 });
  const apart = async () => {
    const [a, b] = [await image(page).boundingBox(), await notes(page).boundingBox()];
    return Math.max(...(['x', 'y', 'width', 'height'] as const).map(side => Math.abs(a![side] - b![side])));
  };
  await expect.poll(apart).toBeLessThan(1);
  await page.evaluate(() => window.postMessage({ type: 'zoomIn' }, location.origin));
  await expect.poll(apart).toBeLessThan(1);
  // The values below are untouched.
  expect((await automation(page, 'pixel', { x: 22, y: 6 })).values).toEqual([500]);

  await show('b.dcm');
  await expect(notes(page)).toBeHidden();
  await image(page).click({ button: 'right' });
  await expect(page.getByText('Notes and Marks')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await show('c.dcm');
  await expect(notes(page)).toBeVisible();
  await menu(page, 'Hide Notes and Marks (Marker)');
  await expect(notes(page)).toBeHidden();
  expect(problems).toEqual([]);
});
