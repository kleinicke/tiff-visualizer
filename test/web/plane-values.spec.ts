import { expect, test } from '@playwright/test';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * The format matrix checks the first plane of each file. Multi-dimensional
 * datasets must also map every channel and Z control position to the right
 * plane. Each plane's mean, minimum and maximum here come from independent
 * readers (czifile, tifffile and readlif), keyed "channel,z".
 */
const CASES: { file: string; planes: Record<string, [number, number, number]> }[] = [
  {
    file: 'test-samples/scientific/synthetic-stack.czi',
    planes: { '0,0': [15.5, 0, 31], '0,1': [55.5, 40, 71], '0,2': [95.5, 80, 111], '1,0': [115.5, 100, 131], '1,1': [155.5, 140, 171], '1,2': [195.5, 180, 211] },
  },
  {
    file: 'test-samples/ome_3ch_z.ome.tif',
    planes: { '0,0': [132.3581, 0, 1200], '0,1': [220.7148, 0, 2000], '1,0': [331.138, 0, 3000], '1,1': [552, 0, 5000], '2,0': [529.9232, 0, 4800], '2,1': [883.3125, 0, 8000] },
  },
  {
    file: 'test-samples/scientific/synthetic-stack.lif',
    planes: { '0,0': [11.5, 0, 23], '0,1': [111.5, 100, 123], '1,0': [1011.5, 1000, 1023], '1,1': [1111.5, 1100, 1123] },
  },
];

for (const { file, planes } of CASES) {
  test(`${path.basename(file)} shows the right plane for every channel and Z`, async ({ page }) => {
    test.setTimeout(90_000);
    await captureViewerMessages(page);
    const problems = collectProblems(page);
    const { inspect } = await openInViewer(page, file);
    const overlay = page.locator('.dataset-overlay');
    const channel = overlay.locator('label', { hasText: /^C\b/ }).locator('select');
    const z = overlay.locator('label', { hasText: /^Z\b/ }).locator('input[type=range]');
    for (const [key, expected] of Object.entries(planes)) {
      const [c, zIndex] = key.split(',').map(Number);
      await channel.selectOption({ index: c });
      await z.fill(String(zIndex));
      await expect.poll(async () => {
        const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height }).catch(() => null);
        const row = region?.rows?.[0];
        return row && [Math.round(row.mean * 1e4) / 1e4, row.min, row.max];
      }, { message: `plane C=${c} Z=${zIndex}`, timeout: 20_000 }).toEqual(expected);
    }
    expect(problems).toEqual([]);
  });
}
