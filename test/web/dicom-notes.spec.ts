import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Notes and marks in DICOM overlay planes: over the image, off until asked for. */

function element(group: number, tag: number, vr: string, value: Buffer | string): Buffer {
  let bytes = typeof value === 'string' ? Buffer.from(value, 'latin1') : value;
  if (bytes.length % 2) bytes = Buffer.concat([bytes, Buffer.from(vr === 'UI' ? '\0' : ' ')]);
  const long = ['OB', 'OW'].includes(vr);
  const head = Buffer.alloc(long ? 12 : 8);
  head.writeUInt16LE(group, 0);
  head.writeUInt16LE(tag, 2);
  head.write(vr, 4, 'latin1');
  if (long) { head.writeUInt32LE(bytes.length, 8); } else { head.writeUInt16LE(bytes.length, 6); }
  return Buffer.concat([head, bytes]);
}
const us = (value: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };

/** A 40 x 30 image of value 500, with a plane that draws a 10 x 4 block at (20, 5). */
function dicom(name?: string): Buffer {
  const [columns, rows] = [40, 30];
  const bits = Buffer.alloc(Math.ceil(columns * rows / 8));
  for (let y = 5; y < 9; y++) for (let x = 20; x < 30; x++) { const i = y * columns + x; bits[i >> 3] |= 1 << (i & 7); }
  const pixels = Buffer.alloc(columns * rows * 2);
  for (let i = 0; i < columns * rows; i++) pixels.writeUInt16LE(500, i * 2);
  const meta = element(0x0002, 0x0010, 'UI', '1.2.840.10008.1.2.1');
  const length = Buffer.alloc(4);
  length.writeUInt32LE(meta.length);
  return Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM'), element(0x0002, 0x0000, 'UL', length), meta,
    element(0x0028, 0x0002, 'US', us(1)), element(0x0028, 0x0004, 'CS', 'MONOCHROME2'),
    element(0x0028, 0x0010, 'US', us(rows)), element(0x0028, 0x0011, 'US', us(columns)),
    element(0x0028, 0x0100, 'US', us(16)), element(0x0028, 0x0101, 'US', us(16)),
    element(0x0028, 0x0102, 'US', us(15)), element(0x0028, 0x0103, 'US', us(0)),
    ...(name === undefined ? [] : [
      element(0x6000, 0x0010, 'US', us(rows)), element(0x6000, 0x0011, 'US', us(columns)),
      element(0x6000, 0x0022, 'LO', name), element(0x6000, 0x0040, 'CS', 'G'),
      element(0x6000, 0x0050, 'SS', Buffer.concat([us(1), us(1)])),
      element(0x6000, 0x0100, 'US', us(1)), element(0x6000, 0x0102, 'US', us(0)),
      element(0x6000, 0x3000, 'OW', bits),
    ]),
    element(0x7fe0, 0x0010, 'OW', pixels),
  ]);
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
