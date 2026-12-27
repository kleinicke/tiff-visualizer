import { test, expect, type Frame } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A minimal explicit-VR little-endian 8×8 uint16 DICOM slice with a uniform value. */
function dicomSlice(z: number, value: number, instance: number, series = '1.2.3.4', seriesNumber = 2): Buffer {
  const element = (group: number, elementId: number, vr: string, data: string | Buffer): Buffer => {
    let bytes = typeof data === 'string' ? Buffer.from(data, 'latin1') : data;
    if (bytes.length % 2) bytes = Buffer.concat([bytes, Buffer.from(vr === 'UI' ? '\0' : ' ')]);
    const long = ['OB', 'OW'].includes(vr);
    const head = Buffer.alloc(long ? 12 : 8);
    head.writeUInt16LE(group, 0);
    head.writeUInt16LE(elementId, 2);
    head.write(vr, 4, 'latin1');
    if (long) head.writeUInt32LE(bytes.length, 8);
    else head.writeUInt16LE(bytes.length, 6);
    return Buffer.concat([head, bytes]);
  };
  const us = (value: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };
  const pixels = Buffer.alloc(128);
  for (let i = 0; i < 64; i++) pixels.writeUInt16LE(value, i * 2);
  const meta = element(0x0002, 0x0010, 'UI', '1.2.840.10008.1.2.1');
  const metaLength = Buffer.alloc(4);
  metaLength.writeUInt32LE(meta.length);
  return Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM'), element(0x0002, 0x0000, 'UL', metaLength), meta,
    element(0x0008, 0x0018, 'UI', `${series}.${instance}`), element(0x0008, 0x0060, 'CS', 'CT'),
    element(0x0020, 0x000d, 'UI', '1.2.3'), element(0x0020, 0x000e, 'UI', series),
    element(0x0020, 0x0011, 'IS', String(seriesNumber)), element(0x0020, 0x0013, 'IS', String(instance)),
    element(0x0020, 0x0032, 'DS', `0\\0\\${z}`), element(0x0020, 0x0037, 'DS', '1\\0\\0\\0\\1\\0'),
    element(0x0028, 0x0002, 'US', us(1)), element(0x0028, 0x0004, 'CS', 'MONOCHROME2'),
    element(0x0028, 0x0010, 'US', us(8)), element(0x0028, 0x0011, 'US', us(8)),
    element(0x0028, 0x0100, 'US', us(16)), element(0x0028, 0x0101, 'US', us(16)),
    element(0x0028, 0x0102, 'US', us(15)), element(0x0028, 0x0103, 'US', us(0)),
    element(0x7fe0, 0x0010, 'OW', pixels),
  ]);
}

test('compares two open images side by side, each in its own full viewer', async ({ page }) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-'));
  const first = path.join(folder, 'first.dcm');
  const second = path.join(folder, 'second.dcm');
  fs.writeFileSync(first, dicomSlice(0, 100, 1));
  fs.writeFileSync(second, dicomSlice(0, 300, 1));

  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles([first, second]);
  await expect(page.locator('.web-image-tab-select')).toHaveCount(2);

  // Comparing needs a selection first.
  await page.locator('[data-web-action="more"]').click();
  await page.locator('[data-web-command="tiffVisualizer.compareWithSelected"]').click();
  await expect(page.locator('#web-toast-region')).toContainText('Select an image for comparison first');

  await page.locator('.web-image-tab-select').nth(0).click();
  await page.locator('[data-web-action="more"]').click();
  await page.locator('[data-web-command="tiffVisualizer.selectForCompare"]').click();
  await page.locator('.web-image-tab-select').nth(1).click();
  await page.locator('[data-web-action="more"]').click();
  await page.locator('[data-web-command="tiffVisualizer.compareWithSelected"]').click();

  await expect(page.locator('#web-compare')).toBeVisible();
  await expect(page.locator('#web-compare-left-name')).toHaveText('second.dcm');
  await expect(page.locator('#web-compare-right-name')).toHaveText('first.dcm');

  const pane = async (side: 'left' | 'right'): Promise<Frame> => {
    const handle = await page.locator(`#web-compare-${side}`).elementHandle();
    return (await handle!.contentFrame())!;
  };
  const valueIn = async (side: 'left' | 'right') => {
    const frame = await pane(side);
    if (!(await frame.locator('body.ready').count())) return null;
    const box = await page.locator(`#web-compare-${side}`).boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    return (await frame.locator('#web-status-size').textContent())?.trim().split(/\s+/).pop();
  };
  await expect.poll(() => valueIn('left'), { timeout: 20_000 }).toBe('300');
  await expect.poll(() => valueIn('right'), { timeout: 20_000 }).toBe('100');
  // Each pane is the full viewer without the site chrome.
  await expect((await pane('left')).locator('.web-legal-nav')).toBeHidden();

  await page.keyboard.press('Escape');
  await expect(page.locator('#web-compare')).toBeHidden();
  await expect(page.locator('.web-image-tab-select')).toHaveCount(2);
});
