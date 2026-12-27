import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { scalarTiff } from './scalar-tiff';

/**
 * Load-time regression check for the standalone viewer.
 *
 * Each case opens a file several times in fresh pages of one browser and
 * measures the time from choosing the file to the viewer's `ready` state. The
 * fastest run is compared with test/web/goldens/load-budgets.json, which
 * stores the baseline measured on a 4-core Linux machine. A case fails only
 * when it is slower than `baseline * factor + slackMs`, so the check catches
 * real regressions (an extra full-image pass, a codec fetched on every open, a
 * lost fast path) rather than runner noise. Results are written to
 * test-results/load-times.json for comparison between commits.
 *
 * Rebaseline after an intended change, on an otherwise idle machine:
 *   UPDATE_LOAD_BUDGETS=1 npx playwright test --config web/playwright.config.ts load-time --workers=1
 */

const BUDGET_PATH = path.resolve('test/web/goldens/load-budgets.json');
const REPORT_PATH = path.resolve('test-results/load-times.json');
const UPDATE = process.env.UPDATE_LOAD_BUDGETS === '1';
const RUNS = Number(process.env.LOAD_TIME_RUNS || 4);
const FACTOR = Number(process.env.LOAD_TIME_FACTOR || 2.5);
const SLACK_MS = 400;

type Case = { name: string; file: () => string };

const generated = path.resolve('test-results/load-time-fixtures');

function syntheticTiff(name: string, width: number, height: number, kind: 'uint16' | 'float32'): string {
  const file = path.join(generated, name);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(generated, { recursive: true });
    const samples = kind === 'float32' ? new Float32Array(width * height) : new Uint16Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const value = Math.sin(x / 37) * Math.cos(y / 23);
      samples[y * width + x] = kind === 'float32' ? value : Math.round((value + 1) * 30000);
    }
    fs.writeFileSync(file, scalarTiff(samples, width, kind === 'float32' ? 32 : 16, kind === 'float32' ? 3 : 1));
  }
  return file;
}

const CASES: Case[] = [
  { name: 'small 8-bit TIFF', file: () => 'test-samples/house.tif' },
  { name: '2048x2048 uint16 TIFF', file: () => syntheticTiff('u16-2048.tif', 2048, 2048, 'uint16') },
  { name: '2048x2048 float32 TIFF', file: () => syntheticTiff('f32-2048.tif', 2048, 2048, 'float32') },
  { name: 'Radiance HDR 1600x1280', file: () => 'test-samples/hdr_pool_rgb.hdr' },
  { name: 'OpenEXR ZIP float32', file: () => 'test-samples/exr_zip_pool_f32.exr' },
  { name: 'PNG 8-bit', file: () => 'test-samples/png_u8_rgb.png' },
  { name: 'JPEG XL (separate module)', file: () => 'test-samples/standalone_rgb8.jxl' },
  { name: 'JPEG 2000 (codec module)', file: () => 'test-samples/standalone_rgb8.jp2' },
  { name: 'DICOM', file: () => 'test-samples/scientific/synthetic-ct.dcm' },
  { name: 'NumPy float32', file: () => 'test-samples/npy_f32_gray.npy' },
];

type Budget = { baselineMs: number };
const results: Record<string, { fastestMs: number; firstMs: number; runs: number[] }> = {};

function readBudgets(): Record<string, Budget> {
  return fs.existsSync(BUDGET_PATH) ? JSON.parse(fs.readFileSync(BUDGET_PATH, 'utf8')) : {};
}

test.describe('load time', () => {
  // One file at a time: parallel opens would measure contention, not the viewer.
  test.describe.configure({ mode: 'serial' });

  test.afterAll(() => {
    fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    fs.writeFileSync(REPORT_PATH, JSON.stringify(results, null, 1) + '\n');
    if (!UPDATE) return;
    const budgets = readBudgets();
    for (const [name, result] of Object.entries(results)) budgets[name] = { baselineMs: result.fastestMs };
    fs.writeFileSync(BUDGET_PATH, JSON.stringify(budgets, null, 1) + '\n');
  });

  for (const loadCase of CASES) {
    test(`${loadCase.name} opens within budget`, async ({ browser }) => {
      test.setTimeout(180_000);
      const file = path.resolve(loadCase.file());
      expect(fs.existsSync(file), `${file} is missing`).toBe(true);
      const runs: number[] = [];
      // One context, a new page per open: like reopening files in one browser
      // or editor session, the HTTP and compiled-code caches stay warm.
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      for (let run = 0; run < RUNS + 1; run++) {
        const page = await context.newPage();
        // The deployment's analytics is irrelevant and unreachable in CI.
        await page.route(/plausible|analytics/, route => route.abort());
        // Measure decoding and display, not page boot: a person picks a file
        // after the page has settled, and boot has its own check elsewhere.
        await page.goto('/', { waitUntil: 'networkidle' });
        await page.waitForTimeout(300);
        await page.evaluate(() => {
          document.getElementById('web-file-input')!.addEventListener('change', () => {
            (window as any).__loadStart = performance.now();
          }, { capture: true, once: true });
        });
        await page.locator('#web-file-input').setInputFiles(file);
        await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60_000, polling: 'raf' });
        const elapsed = await page.evaluate(() => performance.now() - (window as any).__loadStart);
        runs.push(Math.round(elapsed));
        await page.close();
      }
      await context.close();
      // The first open fills the HTTP cache for the bundle and WASM modules.
      const [firstMs, ...warm] = runs;
      const fastestMs = Math.min(...warm);
      results[loadCase.name] = { fastestMs, firstMs, runs };
      console.log(`[load-time] ${loadCase.name}: fastest ${fastestMs} ms, first ${firstMs} ms, runs ${runs.join('/')}`);
      if (UPDATE) return;
      const budget = readBudgets()[loadCase.name];
      expect(budget, `no load budget for ${loadCase.name}; run with UPDATE_LOAD_BUDGETS=1`).toBeTruthy();
      const limit = Math.round(budget.baselineMs * FACTOR + SLACK_MS);
      expect(fastestMs, `${loadCase.name} took ${fastestMs} ms; baseline ${budget.baselineMs} ms, limit ${limit} ms`).toBeLessThanOrEqual(limit);
    });
  }
});
