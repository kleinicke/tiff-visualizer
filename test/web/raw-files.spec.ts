import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Files without a header: the form asks for their layout and remembers it. */

const form = (page: Page) => page.getByRole('form', { name: 'Raw data layout' });
const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;
const pick = (page: Page, name: string, buffer: Buffer) =>
  page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });

/** `images` ramps of 24 x 16 samples: 1000 * image + 24 * y + x. */
function ramps(images: number, write: 'writeUInt16LE' | 'writeUInt16BE' | 'writeFloatLE', header = 0): Buffer {
  const bytes = write === 'writeFloatLE' ? 4 : 2;
  const buffer = Buffer.alloc(header + images * 24 * 16 * bytes, 0xee);
  for (let i = 0; i < images * 24 * 16; i++) buffer[write](Math.floor(i / 384) * 1000 + i % 384, header + i * bytes);
  return buffer;
}

async function start(page: Page): Promise<string[]> {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  return problems;
}

test('a raw file opens with the size and number type the user enters', async ({ page }) => {
  await start(page);
  await pick(page, 'camera.raw', ramps(3, 'writeUInt16BE', 10));
  await expect(form(page)).toBeVisible();
  await expect(page.locator('.image-load-error p')).toContainText('no header');
  const status = form(page).getByRole('status');
  await form(page).getByLabel('Height').fill('16');
  await form(page).getByLabel('Width').fill('9000');
  await expect(status).toContainText('One image of this size needs');
  await expect(form(page).getByRole('button', { name: 'Open' })).toBeDisabled();
  await form(page).getByLabel('Width').fill('24');
  await form(page).getByLabel('Number type').selectOption('u2');
  await form(page).getByLabel('Byte order').selectOption({ label: 'Big endian' });
  await form(page).getByLabel('Bytes to skip first').fill('10');
  await expect(status).toHaveText('3 images, exactly the size of the file.');
  await form(page).getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect(form(page)).toHaveCount(0);
  expect(await pixel(page, 5, 2)).toEqual([53]);
  await page.locator('.dataset-overlay [data-axis="Z"] input[type=range]').fill('2');
  await expect.poll(() => pixel(page, 5, 2)).toEqual([2053]);

  // The answers can be corrected while the image is on screen.
  await page.locator('body > canvas:not(.measure-overlay)').click({ button: 'right' });
  await page.getByText('Raw Data Layout…').click();
  await form(page).getByLabel('Width').fill('12');
  await form(page).getByRole('button', { name: 'Use 96' }).click();
  await form(page).getByRole('button', { name: 'Apply' }).click();
  await expect.poll(async () => (await automation(page, 'inspect')).width).toBe(12);
  await expect.poll(() => pixel(page, 5, 2)).toEqual([29]);
  await expect(form(page)).toBeVisible();
});

test('the next file of the same size opens at once, also after a reload', async ({ page }) => {
  const problems = await start(page);
  // The name says it all; Enter accepts it.
  await pick(page, 'scan_24x16_float32.raw', ramps(1, 'writeFloatLE'));
  await expect(form(page).getByLabel('Width')).toBeFocused();
  await expect(form(page).getByLabel('Number type')).toHaveValue('f4');
  await page.keyboard.press('Enter');
  await expect(page.locator('body')).toHaveClass(/ready/);
  expect(await pixel(page, 5, 2)).toEqual([53]);
  await pick(page, 'second.raw', ramps(1, 'writeFloatLE'));
  await expect(page.locator('.copy-notification')).toContainText('24 × 16');
  await expect.poll(() => pixel(page, 6, 2)).toEqual([54]);
  await page.reload();
  await pick(page, 'third.raw', ramps(1, 'writeFloatLE'));
  await expect(page.locator('body')).toHaveClass(/ready/);
  expect(await pixel(page, 7, 2)).toEqual([55]);
  // Another size asks again, starting from the last answers.
  await pick(page, 'stack.raw', ramps(2, 'writeFloatLE'));
  await expect(form(page).getByLabel('Width')).toHaveValue('24');
  await expect(form(page).getByRole('status')).toContainText('2 images');
  // Cancelling leaves the way back in the message.
  await page.keyboard.press('Escape');
  await expect(form(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Open as raw data…' }).click();
  await expect(form(page)).toBeVisible();
  expect(problems.filter(problem => !/no header/.test(problem))).toEqual([]);
});

test('raw layouts saved in different tabs both survive reopening', async ({ context, page }) => {
  const other = await context.newPage();
  const inputs = [
    { tab: page, data: ramps(1, 'writeFloatLE'), type: 'f4' },
    { tab: other, data: ramps(1, 'writeUInt16LE'), type: 'u2' },
  ];
  // Open both forms before saving either answer.
  for (const { tab, data, type } of inputs) {
    await start(tab);
    await pick(tab, 'unknown.raw', data);
    await form(tab).getByLabel('Width').fill('24');
    await form(tab).getByLabel('Height').fill('16');
    await form(tab).getByLabel('Number type').selectOption(type);
    await form(tab).getByLabel('Values per pixel').fill('1');
    await form(tab).getByLabel('Bytes to skip first').fill('0');
    await form(tab).getByLabel('Byte order').selectOption({ label: 'Little endian (usual)' });
    await expect(form(tab).getByRole('button', { name: 'Open' })).toBeEnabled();
  }
  for (const { tab } of inputs) {
    await form(tab).getByRole('button', { name: 'Open' }).click();
    await expect(tab.locator('body')).toHaveClass(/ready/);
    expect(await pixel(tab, 5, 2)).toEqual([53]);
  }
  for (const { tab, data } of inputs) {
    await tab.reload();
    await pick(tab, 'same-size.raw', data);
    await expect(tab.locator('body')).toHaveClass(/ready/);
    await expect(form(tab)).toHaveCount(0);
    expect(await pixel(tab, 7, 2)).toEqual([55]);
  }
});

test('any file no decoder knows can be opened as raw data; damaged images do not offer it', async ({ page }) => {
  await start(page);
  await pick(page, 'dump.bin', ramps(1, 'writeUInt16LE', 2));
  await page.getByRole('button', { name: 'Open as raw data…' }).click();
  await form(page).getByLabel('Width').fill('24');
  await form(page).getByLabel('Height').fill('16');
  await form(page).getByLabel('Number type').selectOption('u2');
  await form(page).getByLabel('Bytes to skip first').fill('2');
  await form(page).getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('body')).toHaveClass(/ready/);
  expect(await pixel(page, 5, 2)).toEqual([53]);
  await pick(page, 'broken.tif', Buffer.from('no tiff at all'));
  await expect(page.locator('body')).toHaveClass(/error/);
  await expect(page.getByRole('button', { name: 'Open as raw data…' })).toBeHidden();
  // Back on the first tab, the file is still raw data.
  await page.getByRole('tablist', { name: 'Open images' }).getByText('dump.bin').click();
  await expect.poll(() => pixel(page, 5, 2).catch(() => null)).toEqual([53]);
});

test('a large raw stack is read one image at a time', async ({ page }) => {
  const problems = await start(page);
  await page.evaluate(() => {
    const file = new File([new Uint8Array(3000 * 2000 * 5).map((_, i) => Math.floor(i / 6000000) * 40 + i % 7)], 'big_3000x2000.raw');
    const transfer = new DataTransfer(); transfer.items.add(file);
    const input = document.querySelector<HTMLInputElement>('#web-file-input')!;
    input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(form(page).getByRole('status')).toContainText('5 images');
  await form(page).getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('body')).toHaveClass(/ready/);
  await page.locator('.dataset-overlay [data-axis="Z"] input[type=range]').fill('4');
  await expect.poll(() => pixel(page, 1, 0)).toEqual([160 + (4 * 6000000 + 1) % 7]);
  expect(problems.filter(problem => !/no header/.test(problem))).toEqual([]);
});
