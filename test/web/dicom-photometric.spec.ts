import { test, expect, type Locator, type Page } from '@playwright/test';

const SIZE = 64;

function element(group: number, tag: number, vr: string, value: Buffer): Buffer {
  const long = ['OB', 'OW', 'OF', 'SQ', 'UT', 'UN'].includes(vr);
  const head = Buffer.alloc(long ? 12 : 8);
  head.writeUInt16LE(group, 0);
  head.writeUInt16LE(tag, 2);
  head.write(vr, 4, 'latin1');
  if (long) { head.writeUInt32LE(value.length, 8); } else { head.writeUInt16LE(value.length, 6); }
  return Buffer.concat([head, value]);
}
const text = (value: string) => Buffer.from(value.length % 2 ? `${value} ` : value, 'latin1');
const uid = (value: string) => Buffer.from(value.length % 2 ? `${value}\0` : value, 'latin1');
const us = (value: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };

/** A 16-bit DICOM whose left half stores `left` and right half `right`. */
function halvesDicom(photometric: string, left: number, right: number, extra: Buffer[] = [], modality = 'OT'): Buffer {
  const pixels = Buffer.alloc(SIZE * SIZE * 2);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) { pixels.writeUInt16LE(x < SIZE / 2 ? left : right, (y * SIZE + x) * 2); }
  }
  const meta = Buffer.concat([
    element(0x0002, 0x0001, 'OB', Buffer.from([0, 1])),
    element(0x0002, 0x0010, 'UI', uid('1.2.840.10008.1.2.1')),
  ]);
  const groupLength = Buffer.alloc(4);
  groupLength.writeUInt32LE(meta.length);
  return Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM', 'latin1'),
    element(0x0002, 0x0000, 'UL', groupLength), meta,
    element(0x0008, 0x0060, 'CS', text(modality)),
    element(0x0028, 0x0002, 'US', us(1)),
    element(0x0028, 0x0004, 'CS', text(photometric)),
    element(0x0028, 0x0010, 'US', us(SIZE)),
    element(0x0028, 0x0011, 'US', us(SIZE)),
    element(0x0028, 0x0100, 'US', us(16)),
    element(0x0028, 0x0101, 'US', us(16)),
    element(0x0028, 0x0102, 'US', us(15)),
    element(0x0028, 0x0103, 'US', us(0)),
    ...extra,
    element(0x7fe0, 0x0010, 'OW', pixels),
  ]);
}

async function open(page: Page, buffer: Buffer) {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'photometric.dcm', mimeType: 'application/dicom', buffer });
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  return page.locator('body > canvas:not(.measure-overlay)');
}

/** RGBA painted 8 pixels in from the left and right edges. */
function painted(canvas: Locator) {
  return canvas.evaluate((source: HTMLCanvasElement) => {
    const copy = document.createElement('canvas');
    copy.width = source.width;
    copy.height = source.height;
    const context = copy.getContext('2d')!;
    context.drawImage(source, 0, 0);
    return [8, source.width - 8].map(x => Array.from(context.getImageData(x, 8, 1, 1).data));
  });
}

async function hover(page: Page, canvas: Locator, fraction: number) {
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * fraction, box.y + box.height * 0.5);
  await page.mouse.move(box.x + box.width * fraction + 1, box.y + box.height * 0.5 + 1);
}

test('paints MONOCHROME1 DICOM inverted and reads stored values', async ({ page }) => {
  const canvas = await open(page, halvesDicom('MONOCHROME1', 0, 1000));
  // Stored 0 is white, the larger stored value is darker.
  await expect.poll(async () => {
    const [zero, larger] = await painted(canvas);
    return zero[0] === 255 && larger[0] < 255;
  }).toBe(true);

  await hover(page, canvas, 0.75);
  await expect(page.locator('#web-status-size')).toContainText('1000');
  await hover(page, canvas, 0.25);
  await expect(page.locator('#web-status-size')).not.toContainText('1000');
});

test('paints PALETTE COLOR DICOM through its lookup tables', async ({ page }) => {
  // Two 16-bit entries from index 0: index 0 is red, index 1 is blue.
  const descriptor = Buffer.concat([us(2), us(0), us(16)]);
  const table = (first: number, second: number) => Buffer.concat([us(first), us(second)]);
  const canvas = await open(page, halvesDicom('PALETTE COLOR', 0, 1, [
    element(0x0028, 0x1101, 'US', descriptor),
    element(0x0028, 0x1102, 'US', descriptor),
    element(0x0028, 0x1103, 'US', descriptor),
    element(0x0028, 0x1201, 'OW', table(65535, 0)),
    element(0x0028, 0x1202, 'OW', table(0, 0)),
    element(0x0028, 0x1203, 'OW', table(0, 65535)),
  ]));
  await expect.poll(async () => JSON.stringify(await painted(canvas)))
    .toBe(JSON.stringify([[255, 0, 0, 255], [0, 0, 255, 255]]));

  await hover(page, canvas, 0.75);
  await expect(page.locator('#web-status-size')).toContainText('0 0 65535');
});

test('leaves padding out of the range and shows the unit', async ({ page }) => {
  const buffer = halvesDicom('MONOCHROME2', 0, 2000, [
    element(0x0008, 0x0060, 'CS', text('CT')),
    element(0x0028, 0x0120, 'US', us(0)),
    element(0x0028, 0x1052, 'DS', text('-1024')),
    element(0x0028, 0x1053, 'DS', text('1')),
  ]);
  // The right half runs from 500 to 2000; row 8, where the colour is read, holds 1000.
  const pixels = buffer.length - SIZE * SIZE * 2;
  for (let x = SIZE / 2; x < SIZE; x++) {
    buffer.writeUInt16LE(500, pixels + x * 2);
    buffer.writeUInt16LE(1000, pixels + (8 * SIZE + x) * 2);
  }
  const canvas = await open(page, buffer);
  // (1000 - 500) / (2000 - 500); with the padding in the range it would be 1000 / 2000.
  await expect.poll(async () => (await painted(canvas)).map(pixel => pixel[0])).toEqual([0, 85]);
  await hover(page, canvas, 0.75);
  await expect(page.locator('#web-status-size')).toContainText('976 HU');
  await hover(page, canvas, 0.25);
  await expect(page.locator('#web-status-size')).toContainText('-1024 HU');
});

/** F-18, 370 MBq injected one hour before the scan: at 70 kg, 10,000 Bq/ml is SUV 2.76. */
const pet = (weight: string) => {
  const tracer = Buffer.concat([
    element(0x0018, 0x1072, 'TM', text('110000')), element(0x0018, 0x1074, 'DS', text('370000000')),
    element(0x0018, 0x1075, 'DS', text('6586.2')),
  ]);
  const head = Buffer.alloc(8);
  head.writeUInt16LE(0xfffe, 0); head.writeUInt16LE(0xe000, 2); head.writeUInt32LE(tracer.length, 4);
  return halvesDicom('MONOCHROME2', 0, 10_000, [
    element(0x0008, 0x0021, 'DA', text('20240301')), element(0x0008, 0x0022, 'DA', text('20240301')),
    element(0x0008, 0x0031, 'TM', text('120000')), element(0x0008, 0x0032, 'TM', text('120010')),
    element(0x0010, 0x1030, 'DS', text(weight)),
    element(0x0028, 0x0051, 'CS', text('DECY\\ATTN')),
    element(0x0054, 0x0016, 'SQ', Buffer.concat([head, tracer])),
    element(0x0054, 0x1001, 'CS', text('BQML')), element(0x0054, 0x1102, 'CS', text('START')),
  ], 'PT');
};

test('shows SUV beside the values of a PET image', async ({ page }) => {
  const canvas = await open(page, pet('70'));
  await hover(page, canvas, 0.75);
  await expect(page.locator('#web-status-size')).toContainText(/10000\S* Bq\/ml\s+SUV 2\.76/);
  await page.evaluate(() => window.postMessage({ type: 'toggleMeasure' }, '*'));
  await page.locator('.measure-tool', { hasText: /^Rect/ }).first().click();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.7, { steps: 3 });
  await page.mouse.up();
  await expect(page.locator('body')).toContainText(/SUV mean \/ max\s*2\.763 \/ 2\.763/);
});

test('says why a PET image has no SUV', async ({ page }) => {
  const canvas = await open(page, pet(''));
  await hover(page, canvas, 0.75);
  await expect(page.locator('#web-status-size')).toContainText('Bq/ml');
  await expect(page.locator('#web-status-size')).not.toContainText('SUV');
  await canvas.click({ button: 'right' });
  await page.getByText('Show Metadata Panel', { exact: true }).click();
  await expect(page.locator('.metadata-panel')).toContainText("not available: the patient's weight is missing");
});

test('reads label numbers and names in a palette segmentation', async ({ page }) => {
  const descriptor = Buffer.concat([us(3), us(0), us(16)]);
  const table = (...entries: number[]) => Buffer.concat(entries.map(us));
  const segment = Buffer.concat([element(0x0062, 0x0004, 'US', us(2)), element(0x0062, 0x0005, 'LO', text('Tumor'))]);
  const item = Buffer.concat([Buffer.from([0xfe, 0xff, 0x00, 0xe0, segment.length, 0, 0, 0]), segment]);
  const canvas = await open(page, halvesDicom('PALETTE COLOR', 1, 2, [
    element(0x0028, 0x1101, 'US', descriptor),
    element(0x0028, 0x1102, 'US', descriptor),
    element(0x0028, 0x1103, 'US', descriptor),
    element(0x0028, 0x1201, 'OW', table(0, 65535, 0)),
    element(0x0028, 0x1202, 'OW', table(0, 0, 0)),
    element(0x0028, 0x1203, 'OW', table(0, 0, 65535)),
    element(0x0062, 0x0002, 'SQ', item),
  ], 'SEG'));
  // The palette still paints the labels.
  await expect.poll(async () => JSON.stringify(await painted(canvas)))
    .toBe(JSON.stringify([[255, 0, 0, 255], [0, 0, 255, 255]]));
  const status = page.locator('#web-status-size');
  await hover(page, canvas, 0.75);
  await expect(status).toContainText('2 (Tumor)');
  await hover(page, canvas, 0.25);
  await expect(status).toHaveText(/(^|\s)1$/);
});
