import { expect, test, type Page } from '@playwright/test';
import { writePsd } from 'ag-psd';
import { strToU8, zipSync, zlibSync } from 'fflate';
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';

import { readJpegIccProfile } from '../../media/modules/jpeg-info';
import { writeLayerDocument } from '../../media/modules/layer-document-writers';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/**
 * Layered documents keep their stored samples and are drawn through their
 * colour profile, flattened and as layers. The colours are LittleCMS's.
 */
const adobeRgb = readJpegIccProfile(fs.readFileSync('test-samples/jpegfamily/adobe-rgb.jpg'))!;
const stored = [[200, 40, 40], [40, 200, 40], [230, 181, 151], [245, 245, 245]];
const converted = [[233, 35, 35], [0, 201, 0], [247, 182, 151], [245, 245, 245]];
const PATCH = 8;

const patches = () => {
  const width = PATCH * stored.length, data = new Uint8ClampedArray(width * PATCH * 4);
  for (let i = 0; i < data.length; i += 4) { data.set([...stored[Math.floor((i / 4 % width) / PATCH)], 255], i); }
  return { width, height: PATCH, data };
};

async function open(page: Page, name: string, bytes: Uint8Array) {
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}

/** The largest difference between the canvas and the expected colours. */
const offBy = (page: Page, expected: number[][]) => page.evaluate(({ expected, size }) => {
  const canvas = document.querySelector<HTMLCanvasElement>('body > canvas:not(.measure-overlay)')!;
  const copy = document.createElement('canvas');
  copy.width = canvas.width; copy.height = canvas.height;
  const context = copy.getContext('2d')!;
  context.drawImage(canvas, 0, 0);
  return Math.max(...expected.flatMap((colour, i) => {
    const seen = context.getImageData(size * i + size / 2, size / 2, 1, 1).data;
    return colour.map((value, c) => Math.abs(seen[c] - value));
  }));
}, { expected, size: PATCH });

test('a PSD is drawn through its profile, flattened and as layers', async ({ page }) => {
  const problems = collectProblems(page);
  const imageData = patches();
  await open(page, 'adobe-rgb.psd', new Uint8Array(writePsd({
    width: imageData.width, height: PATCH, imageData, imageResources: { iccProfile: adobeRgb },
    children: [{ name: 'Patches', left: 0, top: 0, imageData }],
  } as any)));
  expect(await offBy(page, converted)).toBeLessThanOrEqual(1);
  expect((await automation(page, 'pixel', { x: 4, y: 4 })).values.slice(0, 3)).toEqual(stored[0]);

  await page.getByRole('button', { name: 'Open Layers' }).dispatchEvent('click');
  await expect(page.locator('.layers-panel .layer-name')).toHaveText(['Patches']);
  await page.locator('.layers-diagnostics summary').dispatchEvent('click');
  for (const backend of ['javascript', 'wasm', 'gpu']) {
    await page.locator('.layers-compositor-select').selectOption(backend);
    // A hidden layer shows that this backend has drawn, not the last one.
    const visible = page.locator('.layers-panel .layer-visible').first();
    await visible.dispatchEvent('click');
    await expect.poll(() => offBy(page, converted)).toBeGreaterThan(100);
    await visible.dispatchEvent('click');
    await expect.poll(() => offBy(page, converted), { message: backend }).toBeLessThanOrEqual(1);
  }
  expect(problems).toEqual([]);
});

test('a Photoshop template and a compressed GIMP file open', async ({ page }) => {
  const problems = collectProblems(page);
  await open(page, 'pattern.psdt', fs.readFileSync('test-samples/e2e/pattern.psd'));
  await expect(page.locator('.layered-preview-label')).toContainText('PSD');
  const image = patches();
  const xcf = writeLayerDocument('xcf', [{ id: 'a', name: 'Patches', ...image, channels: 4, typeMax: 255, isFloat: false, visible: true, opacity: 1, blendMode: 'normal', offsetX: 0, offsetY: 0 }] as any, image.width, image.height, image as any);
  await open(page, 'sample.xcf.gz', gzipSync(xcf.data));
  await expect(page.locator('.layered-preview-label')).toContainText('XCF');
  expect(problems).toEqual([]);
});

test('the Metadata panel names the profile of a PSD', async ({ page }) => {
  const imageData = patches();
  await open(page, 'adobe-rgb.psd', new Uint8Array(writePsd({ width: imageData.width, height: PATCH, imageData, imageResources: { iccProfile: adobeRgb } } as any)));
  await page.evaluate(() => window.postMessage({ type: 'toggleMetadata' }, location.origin));
  await expect(page.locator('.metadata-panel, #metadata-panel').first()).toContainText('Adobe');
});

/** An RGB PNG of the patches that carries the profile. */
function png(): Uint8Array {
  const { width, height, data } = patches();
  const rows = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    rows.set(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3), y * (1 + width * 3) + 1 + x * 3);
  }
  const chunk = (type: string, body: Uint8Array) => {
    const out = new Uint8Array(12 + body.length), view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    out.set(strToU8(type), 4); out.set(body, 8);
    let crc = ~0;
    for (const byte of out.subarray(4, 8 + body.length)) { crc ^= byte; for (let k = 0; k < 8; k++) { crc = crc & 1 ? crc >>> 1 ^ 0xedb88320 : crc >>> 1; } }
    view.setUint32(8 + body.length, ~crc);
    return out;
  };
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width); new DataView(header.buffer).setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('iCCP', new Uint8Array(Buffer.concat([strToU8('Adobe\0\0'), zlibSync(adobeRgb)]))),
    chunk('IDAT', zlibSync(rows)), chunk('IEND', new Uint8Array()),
  ]));
}

test('an OpenRaster file is drawn through the profile of its merged image', async ({ page }) => {
  const width = PATCH * stored.length, image = png();
  await open(page, 'adobe-rgb.ora', zipSync({
    mimetype: strToU8('image/openraster'), 'mergedimage.png': image, 'data/layer.png': image,
    'stack.xml': strToU8(`<image w="${width}" h="${PATCH}"><stack><layer name="Patches" src="data/layer.png"/></stack></image>`),
  }));
  expect(await offBy(page, converted)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Reconstructed' }).dispatchEvent('click');
  await expect(page.locator('.layered-preview-fidelity')).toHaveText('matches the saved image');
  expect(await offBy(page, converted)).toBeLessThanOrEqual(1);
});
