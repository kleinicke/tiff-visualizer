import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages } from './viewer-automation';

/**
 * Scientific arrays render from a float32 carrier, which rounded what the
 * pixel readout and measurements reported: 16777217 read 16777216 and a
 * float64 0.1 read 0.10000000149. Samples float32 cannot hold now keep a
 * full-precision copy, and readouts use it. FITS, NetCDF, NIfTI and NPY share
 * it; FITS and NPY (the JavaScript float64 path and the Rust one) are checked
 * here, the others in the Rust tests.
 */

/** A 1x2 NPY array of `descr` holding `values`, written little-endian. */
function npy(descr: '<f8' | '<u4', values: number[]): Buffer {
  let header = `{'descr': '${descr}', 'fortran_order': False, 'shape': (1, ${values.length}), }`;
  header = header.padEnd(Math.ceil((header.length + 11) / 64) * 64 - 11) + '\n';
  const prefix = Buffer.alloc(10);
  Buffer.from('\x93NUMPY', 'latin1').copy(prefix);
  prefix[6] = 1; prefix.writeUInt16LE(header.length, 8);
  const data = Buffer.alloc(values.length * 8);
  values.forEach((value, i) => descr === '<f8' ? data.writeDoubleLE(value, i * 8) : data.writeUInt32LE(value, i * 4));
  return Buffer.concat([prefix, Buffer.from(header, 'latin1'), data.subarray(0, values.length * (descr === '<f8' ? 8 : 4))]);
}

/** A 2x1 FITS image of `bitpix` holding `values`, written big-endian. */
function fits(bitpix: 32 | -64, values: number[]): Buffer {
  const cards = [
    'SIMPLE  =                    T',
    `BITPIX  = ${String(bitpix).padStart(20)}`,
    'NAXIS   =                    2',
    `NAXIS1  = ${String(values.length).padStart(20)}`,
    'NAXIS2  =                    1',
    'END',
  ].map(card => card.padEnd(80)).join('');
  const header = Buffer.from(cards.padEnd(2880), 'latin1');
  const data = Buffer.alloc(2880);
  values.forEach((value, i) => {
    if (bitpix === 32) data.writeInt32BE(value, i * 4);
    else data.writeDoubleBE(value, i * 8);
  });
  return Buffer.concat([header, data]);
}

async function open(page: import('@playwright/test').Page, name: string, buffer: Buffer) {
  await captureViewerMessages(page);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/ready/);
}

test('large int32 FITS samples read back exactly', async ({ page }) => {
  await open(page, 'int32.fits', fits(32, [16777217, -2000000001]));
  expect((await automation(page, 'pixel', { x: 0, y: 0 })).values).toEqual([16777217]);
  expect((await automation(page, 'pixel', { x: 1, y: 0 })).values).toEqual([-2000000001]);
  // The hover readout reads the same samples.
  const readouts: string[] = [];
  await page.exposeFunction('__readout', (value: string) => { readouts.push(value); });
  await page.evaluate(() => window.addEventListener('__testViewerMessage', event => {
    const message = (event as CustomEvent).detail;
    if (message.type === 'pixelFocus') (window as any).__readout(String(message.value));
  }));
  const box = (await page.locator('body > canvas:not(.measure-overlay)').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.5);
  await page.mouse.move(box.x + box.width * 0.26, box.y + box.height * 0.5);
  await expect.poll(() => readouts.join('\n')).toContain('16777217');
});

test('float64 FITS samples read back exactly', async ({ page }) => {
  await open(page, 'double.fits', fits(-64, [0.1, 123456.789012]));
  expect((await automation(page, 'pixel', { x: 0, y: 0 })).values).toEqual([0.1]);
  expect((await automation(page, 'pixel', { x: 1, y: 0 })).values).toEqual([123456.789012]);
  const inspect = await automation(page, 'inspect');
  expect(inspect.sourceNumericType).toBe('float64');
});

test('float64 and uint32 NPY samples read back exactly', async ({ page }) => {
  await open(page, 'double.npy', npy('<f8', [0.1, 123456.789012]));
  expect((await automation(page, 'pixel', { x: 0, y: 0 })).values).toEqual([0.1]);
  expect((await automation(page, 'pixel', { x: 1, y: 0 })).values).toEqual([123456.789012]);
  await page.locator('#web-file-input').setInputFiles({ name: 'wide.npy', mimeType: 'application/octet-stream', buffer: npy('<u4', [4000000001, 16777217]) });
  await expect.poll(async () => (await automation(page, 'pixel', { x: 0, y: 0 })).values).toEqual([4000000001]);
  expect((await automation(page, 'pixel', { x: 1, y: 0 })).values).toEqual([16777217]);
});
