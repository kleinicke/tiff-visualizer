import { expect, test } from '@playwright/test';
import fs from 'node:fs';

import { captureViewerMessages, collectProblems } from './viewer-automation';

/** `file` with attachments, laid out as ZEN writes them. */
function withAttachments(file: Buffer, attachments: { name: string, type: string, data: Buffer }[]): Buffer {
  const segment = (id: string, data: Buffer) => {
    const header = Buffer.alloc(32);
    header.write(id, 'latin1');
    header.writeBigInt64LE(BigInt(data.length), 16);
    header.writeBigInt64LE(BigInt(data.length), 24);
    return Buffer.concat([header, data]);
  };
  const parts = [file];
  let position = file.length;
  const entries = attachments.map(({ name, type, data }) => {
    const entry = Buffer.alloc(128);
    entry.write('A1', 'latin1');
    entry.writeBigInt64LE(BigInt(position), 12);
    entry.write(type, 40, 'latin1');
    entry.write(name, 48, 'latin1');
    const head = Buffer.alloc(256);
    head.writeInt32LE(data.length, 0);
    entry.copy(head, 16);
    parts.push(segment('ZISRAWATTACH', Buffer.concat([head, data])));
    position += parts[parts.length - 1].length;
    return entry;
  });
  const count = Buffer.alloc(256);
  count.writeInt32LE(entries.length, 0);
  const result = Buffer.concat([...parts, segment('ZISRAWATTDIR', Buffer.concat([count, ...entries]))]);
  result.writeBigInt64LE(BigInt(position), 32 + 0x48);
  return result;
}

const stack = fs.readFileSync('test-samples/scientific/synthetic-stack.czi');

test('a CZI slide shows its label and overview beside the image', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const jpeg = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 60; canvas.height = 20;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ff0000'; context.fillRect(0, 0, 60, 20);
    return canvas.toDataURL('image/jpeg', 0.95).split(',')[1];
  }), 'base64');
  const slide = withAttachments(stack, [
    { name: 'EventList', type: 'CZEVL', data: Buffer.alloc(16) },
    { name: 'Label', type: 'CZI', data: fs.readFileSync('test-samples/scientific/synthetic-czi-none.czi') },
    { name: 'SlidePreview', type: 'JPG', data: jpeg },
    { name: 'Thumbnail', type: 'JPG', data: jpeg },
  ]);
  const open = async (name: string, buffer: Buffer) => {
    await page.locator('#web-file-input').setInputFiles({ name, mimeType: '', buffer });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  };
  const image = page.locator('body > canvas:not(.measure-overlay)').first();
  const entry = page.getByRole('menuitem', { name: 'Slide Label and Overview…' });
  await open('slide.czi', slide);
  await expect(async () => {
    await page.keyboard.press('Escape');
    await image.click({ button: 'right' });
    await expect(entry).toBeVisible({ timeout: 500 });
  }).toPass();
  await entry.click();
  const panel = page.locator('.slide-photos');
  await expect(panel.locator('figcaption')).toHaveText(['Label', 'Whole slide']);
  const photos = panel.locator('canvas');
  await expect(photos).toHaveCount(2);
  const [label, overview] = await photos.evaluateAll(list => list.map(node => {
    const canvas = node as HTMLCanvasElement;
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    return { width: canvas.width, height: canvas.height, first: [...data.slice(0, 3)], values: new Set(data).size };
  }));
  expect(label.values, 'the label is a picture, not a flat area').toBeGreaterThan(3);
  expect([overview.width, overview.height]).toEqual([60, 20]);
  expect(overview.first[0]).toBeGreaterThan(240);
  expect(overview.first[1]).toBeLessThan(15);

  // Another file has no label, and the panel of the last one goes.
  await open('plain.czi', stack);
  await expect(panel).toBeHidden();
  await image.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Maximum Projection over Z' })).toBeVisible();
  await expect(entry).toHaveCount(0);
  expect(problems).toEqual([]);
});
