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

const run = (page: import('@playwright/test').Page, command: string) => page.evaluate(name => {
  (window as any).acquireVsCodeApi().postMessage({ type: 'executeCommand', command: name });
}, command);

test('website runs the extension commands that only needed a host handler', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'web-commands-')), 'slice.dcm');
  fs.writeFileSync(file, dicomSlice(0, 250, 1));
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(file);
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect(page.locator('#web-status-size')).toContainText('8');

  // None of them falls through to the "requires the VS Code extension" notice.
  const toast = page.locator('#web-toast-region');
  await run(page, 'tiffVisualizer.copyImageInfo');
  await expect(toast).toContainText('Image information copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('File: slice.dcm');
  expect(copied).toContain('Size: 8 × 8');

  // On by default on the website; the choice is kept across reloads.
  await run(page, 'tiffVisualizer.toggleScrollToZoom');
  await expect(toast).toContainText('Scroll to zoom off');
  await page.reload();
  await page.locator('#web-file-input').setInputFiles(file);
  await expect(page.locator('body')).toHaveClass(/ready/);
  await run(page, 'tiffVisualizer.toggleScrollToZoom');
  await expect(toast).toContainText('Scroll to zoom on');

  await run(page, 'tiffVisualizer.setGamma');
  await expect(page.locator('#web-control-popover')).toBeVisible();
  await page.keyboard.press('Escape');

  page.once('dialog', dialog => dialog.accept());
  await run(page, 'tiffVisualizer.resetAllSettings');
  await expect(toast).toContainText('reset to defaults');
  await expect(toast).not.toContainText('requires the VS Code extension');
});
