import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

test('Sintel depth preserves top-down metres and renders like the equivalent grayscale PFM', async ({ page }, testInfo) => {
  const file = 'test-samples/sintel.dpt';
  const data = fs.readFileSync(file);
  const width = data.readInt32LE(4), height = data.readInt32LE(8);
  // PFM stores the bottom row first. Keep the same float bits on every row.
  const pfm = testInfo.outputPath('depth.pfm');
  const rows = Array.from({ length: height }, (_, i) => {
    const start = 12 + (height - 1 - i) * width * 4;
    return data.subarray(start, start + width * 4);
  });
  fs.writeFileSync(pfm, Buffer.concat([Buffer.from(`Pf\n${width} ${height}\n-1.0\n`), ...rows]));

  await captureViewerMessages(page);
  const problems = collectProblems(page);
  const workers: string[] = [];
  page.on('worker', worker => workers.push(worker.url()));
  const { inspect } = await openInViewer(page, file);
  expect(inspect).toMatchObject({ width, height, channels: 1, isFloat: true });
  for (const [x, y] of [[0, 0], [1, height - 1], [width - 1, 0], [width >> 1, height >> 1]]) {
    const pixel = await automation(page, 'pixel', { x, y });
    expect(pixel.values).toEqual([data.readFloatLE(12 + 4 * (y * width + x))]);
  }
  const image = (await automation(page, 'capture')).png;
  expect(workers.filter(url => /(?:fastRaw|decode)Worker/i.test(url))).toEqual([]);
  await openInViewer(page, pfm);
  const reference = (await automation(page, 'capture')).png;
  expect(image === reference, 'same displayed pixels as the PFM reference').toBe(true);
  expect(problems).toEqual([]);
});
