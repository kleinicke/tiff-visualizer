import { test, expect } from '@playwright/test';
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

test('opens a picked folder as one DICOM dataset with series and position-ordered slices', async ({ page }) => {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dicom-folder-')), 'CT_scan');
  fs.mkdirSync(folder);
  // Extensionless files in shuffled name order: slices must sort by position.
  fs.writeFileSync(path.join(folder, 'IM0000'), dicomSlice(10, 300, 3));
  fs.writeFileSync(path.join(folder, 'IM0001'), dicomSlice(0, 100, 1));
  fs.writeFileSync(path.join(folder, 'IM0002'), dicomSlice(5, 200, 2));
  fs.writeFileSync(path.join(folder, 'scout.dcm'), dicomSlice(0, 999, 1, '1.2.3.5', 1));
  fs.writeFileSync(path.join(folder, 'README.txt'), 'not an image');

  await page.goto('/');
  await page.locator('[data-web-action="more"]').click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-web-command="tiffVisualizer.openDicomFolder"]').click();
  await (await chooser).setFiles(folder);

  await expect(page.locator('.web-image-tab-select')).toHaveCount(1);
  await expect(page.locator('.web-image-tab-select')).toContainText('CT_scan/');
  const series = page.locator('.dataset-overlay select');
  await expect(series).toBeVisible();
  await expect(series.locator('option')).toHaveText(['Series 1 · CT', 'Series 2 · CT']);
  // The scout comes first by number, the scan has more slices.
  await expect(series.locator('option:checked')).toHaveText('Series 2 · CT');

  const valueAt = async () => {
    await expect(page.locator('body')).toHaveClass(/ready/);
    await page.mouse.move(500, 380);
    return (await page.locator('#web-status-size').textContent())?.trim().split(/\s+/).pop();
  };
  await expect.poll(valueAt).toBe('100');
  const slice = page.locator('.dataset-overlay input[type=range]');
  await expect(slice).toHaveAttribute('max', '2');
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ArrowRight');
  await expect.poll(valueAt).toBe('200');
  await page.keyboard.press('ArrowRight');
  await expect.poll(valueAt).toBe('300');
});
