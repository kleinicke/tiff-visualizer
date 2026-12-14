import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * Returning to an image is a different path from opening it: the previous
 * file's decoded snapshot is restored (`captureDecoded`) or the file is
 * decoded again while another one is cached. For every format-matrix file,
 * open it, open a second image, select the first tab again and compare the
 * result with the same goldens as a first open. The second image is one of
 * three formats that carry their own calibration and processor state (TIFF
 * resolution tags, DICOM spacing, CZI scaling), which must not leak into the
 * revisited image.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GOLDEN_PATH, blockMeans, compare } = require('../format-matrix-common.cjs');
const goldens = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, any>;

const OTHERS = ['test-samples/house.tif', 'test-samples/scientific/synthetic-ct.dcm', 'test-samples/scientific/synthetic-stack.czi'];
const FALLBACK = 'test-samples/png_u8_rgb.png';

test.describe('format matrix after switching away and back', () => {
  test.describe.configure({ mode: 'parallel' });
  for (const file of Object.keys(goldens)) for (const second of OTHERS) {
    test(`${path.basename(file)} is unchanged after visiting ${path.basename(second)}`, async ({ page }) => {
      test.setTimeout(90_000);
      await captureViewerMessages(page);
      const problems = collectProblems(page);
      await openInViewer(page, file);
      const other = file === second ? FALLBACK : second;
      const otherGolden = goldens[other].decoded;
      await page.locator('#web-file-input').setInputFiles(path.resolve(other));
      await expect.poll(async () => {
        const inspect = await automation(page, 'inspect').catch(() => null);
        return inspect && [inspect.width, inspect.height, inspect.channels];
      }, { timeout: 30_000 }).toEqual([otherGolden.width, otherGolden.height, otherGolden.channels]);

      await page.locator('.web-image-tab-select[data-image-index="0"]').click();
      const golden = goldens[file];
      let inspect: any;
      await expect.poll(async () => {
        inspect = await automation(page, 'inspect').catch(() => null);
        return inspect && [inspect.width, inspect.height, inspect.channels];
      }, { timeout: 30_000 }).toEqual([golden.decoded.width, golden.decoded.height, golden.decoded.channels]);
      const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
      let summary = blockMeans((await automation(page, 'capture')).png);
      for (let attempt = 0; attempt < 5; attempt++) {
        await page.waitForTimeout(150);
        const next = blockMeans((await automation(page, 'capture')).png);
        if (JSON.stringify(next) === JSON.stringify(summary)) break;
        summary = next;
      }
      expect(compare(golden, inspect, region.rows, summary)).toEqual([]);
      expect(problems, 'no page or console errors').toEqual([]);
    });
  }
});
