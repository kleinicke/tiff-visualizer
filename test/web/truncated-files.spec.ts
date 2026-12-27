import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages } from './viewer-automation';

/**
 * A download cut short or a file still being written must not leave the
 * viewer stuck, show an empty image as if it were valid, or break later
 * opens. For every format-matrix file, open its first half and its first
 * twentieth: the viewer has to settle on either an image with real samples or
 * a visible error, without page errors or switching a GPU path off, and the
 * next (complete) file has to open normally.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GOLDEN_PATH } = require('../format-matrix-common.cjs');
const goldens = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, any>;
const GOOD = 'test-samples/png_u16_gray.png';
// Multi-layer and alpha-only EXRs, cut short, once froze the page: after the
// Rust decoder refused them, a former JavaScript fallback looped on the missing
// chunks.
const EXTRA = ['test-samples/exr_named_aovs.exr', 'test-samples/exr_multilayer_aovs.exr', 'test-samples/exr_alpha_only.exr'];

test.describe('truncated files', () => {
  test.describe.configure({ mode: 'parallel' });
  for (const file of [...Object.keys(goldens), ...EXTRA]) for (const fraction of [0.5, 0.05]) {
    test(`${path.basename(file)} cut to ${fraction * 100}%`, async ({ page }) => {
      test.setTimeout(60_000);
      const problems: string[] = [];
      page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
      page.on('console', message => {
        if (/Disabled .*after render failure/.test(message.text())) problems.push(message.text());
      });
      await captureViewerMessages(page);
      await page.goto('/');
      const bytes = fs.readFileSync(file);
      await page.locator('#web-file-input').setInputFiles({
        name: path.basename(file), mimeType: 'application/octet-stream',
        buffer: bytes.subarray(0, Math.max(16, Math.floor(bytes.length * fraction))),
      });
      let state = '';
      await expect.poll(async () => {
        state = await page.evaluate(() => document.body.classList.contains('ready') ? 'ready'
          : document.body.classList.contains('error') ? 'error' : '');
        return state;
      }, { timeout: 30_000, message: 'the viewer settles on an image or an error' }).not.toBe('');
      if (state === 'ready') {
        const inspect = await automation(page, 'inspect');
        const row = (await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height })).rows[0];
        expect(Number.isFinite(row.mean), 'an image shown as loaded has samples').toBe(true);
      } else {
        // Automation (Python, REST, MCP) gets the viewer's message at once
        // instead of waiting out its loading deadline.
        const asked = Date.now();
        const failure = await automation(page, 'inspect').then(() => '', error => (error as Error).message);
        expect(failure).not.toMatch(/still loading|failed to fill whole buffer|reference to missing bytes|^$/);
        expect(Date.now() - asked).toBeLessThan(5000);
      }

      await page.locator('#web-file-input').setInputFiles(path.resolve(GOOD));
      await expect.poll(async () => {
        const inspect = await automation(page, 'inspect').catch(() => null);
        if (inspect?.width !== 16) return null;
        const row = (await automation(page, 'region', { x: 0, y: 0, width: 16, height: 10 })).rows[0];
        return row.max;
      }, { timeout: 20_000, message: 'a complete file opens afterwards' }).toBe(65535);
      expect(problems).toEqual([]);
    });
  }
});
