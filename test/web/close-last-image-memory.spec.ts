import { test, expect, type Page } from '@playwright/test';
import { automation, captureViewerMessages } from './viewer-automation';

const WIDTH = 2048, HEIGHT = 2048;

/** One-strip uncompressed float32 TIFF: 16 MiB of samples. */
function floatTiff(): Buffer {
  const tagCount = 9, ifd = 8, data = 128; // past the IFD, 4-byte aligned
  const sampleBytes = WIDTH * HEIGHT * 4;
  const bytes = Buffer.alloc(data + sampleBytes);
  bytes.write('II', 0, 'latin1');
  bytes.writeUInt16LE(42, 2);
  bytes.writeUInt32LE(ifd, 4);
  const tags = [
    [256, 4, WIDTH], [257, 4, HEIGHT], [258, 3, 32], [259, 3, 1], [262, 3, 1],
    [273, 4, data], [277, 3, 1], [279, 4, sampleBytes], [339, 3, 3],
  ];
  bytes.writeUInt16LE(tagCount, ifd);
  tags.forEach(([tag, type, value], i) => {
    const at = ifd + 2 + i * 12;
    bytes.writeUInt16LE(tag, at);
    bytes.writeUInt16LE(type, at + 2);
    bytes.writeUInt32LE(1, at + 4);
    if (type === 3) bytes.writeUInt16LE(value, at + 8); else bytes.writeUInt32LE(value, at + 8);
  });
  const samples = new Float32Array(bytes.buffer, bytes.byteOffset + data, WIDTH * HEIGHT);
  for (let i = 0; i < samples.length; i++) samples[i] = (i % 4093) / 4093;
  return bytes;
}

async function backingMiB(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  return async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    const usage = await cdp.send('Runtime.getHeapUsage') as { backingStorageSize?: number };
    return (usage.backingStorageSize ?? 0) / 1048576;
  };
}

// The viewer released an image's samples only when the next one opened, so
// closing the last tab kept the whole decoded image alive. A pixel readout
// also builds the measurement view of the samples, which outlived the close
// the same way.
for (const readout of [false, true]) {
  test(`closing the last image releases its decoded samples${readout ? ' after a pixel readout' : ''}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'reads V8 heap usage through CDP');
    await captureViewerMessages(page);
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name: 'float.tif', mimeType: 'image/tiff', buffer: floatTiff() });
    await expect(page.locator('body')).toHaveClass(/ready/);
    if (readout) expect((await automation(page, 'pixel', { x: 1, y: 0 })).values).toHaveLength(1);
    const measure = await backingMiB(page);
    // Sanity check that the measure sees the decoded image while it is open.
    expect(await measure()).toBeGreaterThan(16);
    await page.locator('.web-image-tab-close').first().click();
    await expect(page.locator('.web-image-tab-close')).toHaveCount(0);
    await expect.poll(measure).toBeLessThan(8);
  });
}
