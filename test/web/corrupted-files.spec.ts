import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages } from './viewer-automation';

/**
 * Damaged files that are not short: every format-matrix file with 24 bytes
 * past its first 64 overwritten (three fixed seeds). The viewer has to stay
 * responsive and settle on an image or a visible error, without page errors,
 * and the next file has to open. A corrupt multi-layer EXR once froze the
 * page: the Rust decoder refused it and a former JavaScript fallback looped.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GOLDEN_PATH } = require('../format-matrix-common.cjs');
const FILES = [
  ...Object.keys(JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'))),
  'test-samples/exr_named_aovs.exr',
  'test-samples/exr_multilayer_aovs.exr',
];
const GOOD = 'test-samples/png_u16_gray.png';

function corrupt(bytes: Buffer, seed: number): Buffer {
  const out = Buffer.from(bytes);
  let state = (seed * 2654435761) >>> 0;
  const random = () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  // The first 64 bytes stay, so the file is still routed as its format.
  for (let i = 0; i < 24; i++) {
    const at = 64 + Math.floor(random() * Math.max(1, out.length - 64));
    if (at < out.length) out[at] = Math.floor(random() * 256);
  }
  return out;
}

test.describe('corrupted files', () => {
  test.describe.configure({ mode: 'parallel' });
  for (const file of FILES) for (const seed of [1, 2, 3]) {
    test(`${path.basename(file)} with corrupt bytes (seed ${seed})`, async ({ page }) => {
      test.setTimeout(60_000);
      const problems: string[] = [];
      page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
      page.on('crash', () => problems.push('page crashed'));
      await captureViewerMessages(page);
      await page.goto('/');
      await page.locator('#web-file-input').setInputFiles({
        name: path.basename(file), mimeType: 'application/octet-stream',
        buffer: corrupt(fs.readFileSync(file), seed),
      });
      // A page busy in a loop never answers, so each read has its own limit.
      const read = () => Promise.race([
        page.evaluate(() => document.body.classList.contains('error') ? 'error'
          : document.body.classList.contains('ready') ? 'ready' : ''),
        new Promise<string>(resolve => setTimeout(() => resolve('unresponsive'), 5000)),
      ]);
      let state = '';
      await expect.poll(async () => (state = await read()), {
        timeout: 30_000, message: 'the viewer settles on an image or an error',
      }).toMatch(/^(ready|error|unresponsive)$/);
      expect(state, 'the page stays responsive').not.toBe('unresponsive');
      if (state === 'error') await expect(page.locator('.image-load-error')).not.toBeEmpty();

      await page.locator('#web-file-input').setInputFiles(path.resolve(GOOD));
      await expect.poll(async () => (await automation(page, 'inspect').catch(() => null))?.width, {
        timeout: 20_000, message: 'a complete file opens afterwards',
      }).toBe(16);
      expect(problems).toEqual([]);
    });
  }
});
