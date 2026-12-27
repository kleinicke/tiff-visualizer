import { test, expect, type Page } from '@playwright/test';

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

/** Drops a folder: a minimal FileSystemDirectoryEntry tree over in-page Files. */
async function dropFolder(page: Page, folder: string, files: Record<string, number[]>) {
  await page.evaluate(({ folder, files }) => {
    const fileEntry = (name: string, bytes: number[]) => ({
      name, isFile: true, isDirectory: false,
      file: (resolve: (file: File) => void) => resolve(new File([new Uint8Array(bytes)], name)),
    });
    const directory = (name: string, children: any[]) => ({
      name, isFile: false, isDirectory: true,
      createReader: () => {
        let done = false;
        return { readEntries: (resolve: (entries: any[]) => void) => { resolve(done ? [] : children); done = true; } };
      },
    });
    const root = directory(folder, Object.entries(files).map(([name, bytes]) => fileEntry(name, bytes)));
    const transfer = {
      types: ['Files'],
      files: [new File([], folder)],
      items: [{ kind: 'file', webkitGetAsEntry: () => root }],
    };
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: transfer });
    window.dispatchEvent(event);
  }, { folder, files });
}

test('a dropped DICOM folder opens as one dataset', async ({ page }) => {
  await page.goto('/');
  await dropFolder(page, 'CT_drop', {
    IM2: [...dicomSlice(5, 200, 2)],
    IM1: [...dicomSlice(0, 100, 1)],
    'notes.txt': [104, 105],
  });
  await expect(page.locator('.web-image-tab-select')).toHaveCount(1);
  await expect(page.locator('.web-image-tab-select')).toContainText('CT_drop/');
  await expect(page.locator('.dataset-overlay input[type=range]')).toHaveAttribute('max', '1');
});

test('a dropped folder without DICOM opens its images as tabs', async ({ page }) => {
  // A 2x1 8-bit PGM and an unrelated text file.
  const pgm = [...Buffer.from('P5\n2 1\n255\n'), 10, 20];
  await page.goto('/');
  await dropFolder(page, 'shots', { 'a.pgm': pgm, 'b.pgm': pgm, 'readme.txt': [104] });
  await expect(page.locator('.web-image-tab-select')).toHaveCount(2);
});
