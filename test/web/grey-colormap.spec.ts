import { expect, test, type Page } from '@playwright/test';

import { automation, captureViewerMessages } from './viewer-automation';

/**
 * The browser expands a grey 8-bit JPEG or PNG to RGBA. The viewer must go on
 * treating it as one channel, or a display colormap leaves it grey.
 */

/** Grey baseline JPEG (one component), built from an 8x8 DC-only stream. */
function greyJpeg(width: number, height: number): number[] {
  const u16 = (v: number) => [v >> 8, v & 255];
  // One code, 0: the block ends after its DC value.
  const dht = (cls: number, symbols: number[]) => [0xff, 0xc4, ...u16(19 + symbols.length), cls << 4, symbols.length, ...Array(15).fill(0), ...symbols];
  const blocks = Math.ceil(width / 8) * Math.ceil(height / 8);
  const bits: number[] = [];
  const put = (value: number, count: number) => { for (let i = count - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  // Codes 00 and 01: no difference, and a difference of 6 bits.
  const dc = [0xff, 0xc4, ...u16(21), 0x00, 0, 2, ...Array(14).fill(0), 0, 6];
  for (let b = 0; b < blocks; b++) {
    if (b === 0) { put(0b01, 2); put(42, 6); } else { put(0b00, 2); }
    put(0b0, 1);
  }
  while (bits.length % 8) bits.push(1);
  const scan: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    const byte = parseInt(bits.slice(i, i + 8).join(''), 2);
    scan.push(byte);
    if (byte === 0xff) scan.push(0);
  }
  return [
    0xff, 0xd8,
    0xff, 0xdb, ...u16(67), 0, ...Array(64).fill(8),
    0xff, 0xc0, ...u16(11), 8, ...u16(height), ...u16(width), 1, 1, 0x11, 0,
    ...dc, ...dht(1, [0]),
    0xff, 0xda, ...u16(8), 1, 1, 0, 0, 63, 0,
    ...scan, 0xff, 0xd9,
  ];
}

async function open(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({ name, mimeType, buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 15_000 });
}

/** A drawn pixel of the picture on screen. */
async function drawn(page: Page): Promise<number[]> {
  const { png } = await automation(page, 'capture');
  return page.evaluate(async source => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + source;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
  }, png);
}

// Above and below 100,000 pixels the viewer keeps the browser's element or
// reads the samples back at once.
for (const [size, width, height] of [['small', 64, 48], ['large', 640, 480]] as const) {
  test(`a ${size} grey JPEG is one channel and takes a colormap`, async ({ page }) => {
    await open(page, 'grey.jpg', 'image/jpeg', Buffer.from(greyJpeg(width, height)));
    const inspect = await automation(page, 'inspect');
    expect([inspect.width, inspect.height, inspect.channels]).toEqual([width, height, 1]);
    const { values } = await automation(page, 'pixel', { x: 3, y: 3 });
    expect(values).toEqual([170]);
    expect(await drawn(page)).toEqual([170, 170, 170]);
    await page.evaluate(() => window.postMessage({ type: 'setDisplayColormap', colormap: 'viridis' }, '*'));
    await expect.poll(async () => new Set(await drawn(page)).size).toBe(3);
    await page.evaluate(() => window.postMessage({ type: 'setDisplayColormap', colormap: 'none' }, '*'));
    await expect.poll(() => drawn(page)).toEqual([170, 170, 170]);
  });

  test(`a ${size} grey PNG takes a colormap`, async ({ page }) => {
    await captureViewerMessages(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const { deflateSync, crc32 } = await import('node:zlib');
    const chunk = (type: string, data: Buffer) => {
      const body = Buffer.concat([Buffer.from(type), data]);
      const out = Buffer.alloc(body.length + 8);
      out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
      return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8;
    const row = Buffer.alloc(width + 1, 90); row[0] = 0;
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
      chunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
    await page.locator('#web-file-input').setInputFiles({ name: 'grey.png', mimeType: 'image/png', buffer: png });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 15_000 });
    await expect.poll(() => drawn(page)).toEqual([90, 90, 90]);
    await page.evaluate(() => window.postMessage({ type: 'setDisplayColormap', colormap: 'viridis' }, '*'));
    await expect.poll(async () => new Set(await drawn(page)).size).toBe(3);
  });
}
