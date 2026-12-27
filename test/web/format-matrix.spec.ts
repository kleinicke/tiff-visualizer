import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * End-to-end format matrix: the standalone viewer opens one representative
 * file per supported decoder (and per extension family), and every result is
 * compared with test/web/goldens/format-matrix.json:
 *
 * - `decoded`: what the automation API reports about the source samples
 *   (dimensions, channels, numeric domain) and full-image region statistics.
 *   These are exact apart from float rounding, so a decoder regression that
 *   changes values fails even when the rendering looks similar.
 * - `rendered`: the displayed RGBA captured from the viewer, reduced to an
 *   8x8 grid of block means. A small tolerance absorbs browser-codec and GPU
 *   rounding differences; flips, channel swaps and blank canvases do not fit.
 *   The exact SHA-256 is kept for information and for `FORMAT_MATRIX_STRICT=1`.
 *
 * Fixtures without a committed sample are produced by
 * scripts/make-e2e-raster-fixtures.py and scripts/make-e2e-layered-fixtures.mjs.
 * Refresh goldens only after checking that the new output is correct:
 *   UPDATE_FORMAT_GOLDENS=1 npx playwright test --config web/playwright.config.ts format-matrix
 */

type Case = { file: string; note?: string; split?: 'jp2' | 'fits' };

const FORMAT_CASES: Case[] = [
  // TIFF family: core decoder, float, palette, BigTIFF, and the heavy codec module.
  { file: 'test-samples/house.tif' },
  { file: 'test-samples/zstd_ref_f32.tif' },
  { file: 'test-samples/palette.tif' },
  { file: 'test-samples/bigtiff_u16.tif' },
  { file: 'test-samples/lerc_f32.tif', note: 'heavy codec module' },
  { file: 'test-samples/jp2_rgb8.tif', note: 'heavy codec module' },
  { file: 'test-samples/jxl_u16.tif' },
  { file: 'test-samples/jpegfamily/tiff-12bit-ycbcr.tif', note: 'heavy codec module' },
  { file: 'test-samples/jpegfamily/tiff-lossless16-mosaic.tif', note: 'heavy codec module' },
  { file: 'test-samples/ome_3ch_z.ome.tif' },
  { file: 'test-samples/e2e/geotiff_nodata_f32.tif', note: 'GDAL no-data and NaN excluded' },
  { file: 'test-samples/camera_raw.dng', note: 'the embedded JPEG' },
  // Other HDR/scientific rasters.
  { file: 'test-samples/exr_zip_rgba_half_id.exr' },
  { file: 'test-samples/exr_luminance_chroma_zip.exr', note: 'luminance/chroma' },
  { file: 'test-samples/pfm_color.pfm' },
  { file: 'test-samples/pfm_gray.pfm' },
  { file: 'test-samples/sintel.dpt' },
  { file: 'test-samples/hdr_pool_rgb.hdr' },
  { file: 'test-samples/test.ppm' },
  { file: 'test-samples/test.pgm' },
  { file: 'test-samples/test.pbm' },
  { file: 'test-samples/rgba.pam', note: 'PAM with alpha' },
  { file: 'test-samples/npy_u8_rgb.npy' },
  { file: 'test-samples/npy_f32_gray.npy' },
  { file: 'test-samples/npz_f32.npz' },
  { file: 'test-samples/e2e/pattern_i16.nii' },
  { file: 'test-samples/volumes/pattern_i16_gzip.nrrd' },
  { file: 'test-samples/volumes/pattern_f32_zlib.mha' },
  { file: 'test-samples/volumes/pattern_f32.mrc' },
  { file: 'test-samples/volumes/pattern_f32.mrc.gz', note: 'any format in a gzip file' },
  { file: 'test-samples/tensors/tensors.safetensors' },
  { file: 'test-samples/tensors/tensor.pt' },
  { file: 'test-samples/tensors/variables.mat' },
  // Browser-decoded and simple raster formats.
  { file: 'test-samples/png_u8_rgb.png' },
  { file: 'test-samples/png_u16_gray.png' },
  { file: 'test-samples/e2e/pattern.jpg' },
  { file: 'test-samples/e2e/pattern.webp' },
  { file: 'test-samples/e2e/pattern.avif' },
  { file: 'test-samples/e2e/pattern.bmp' },
  { file: 'test-samples/e2e/pattern.ico' },
  { file: 'test-samples/e2e/pattern_rgba.tga' },
  { file: 'test-samples/e2e/pattern.sgi' },
  // Codecs with their own modules.
  { file: 'test-samples/jpegfamily/near2-12bit.jls', note: 'JPEG-LS' },
  { file: 'test-samples/jpegfamily/lossless-rgb8.jpg', note: 'lossless JPEG' },
  { file: 'test-samples/standalone_rgb8.jxl' },
  { file: 'test-samples/standalone_f32.jxl' },
  { file: 'test-samples/standalone_rgb8.jxr' },
  { file: 'test-samples/standalone_gray16.jxr' },
  { file: 'test-samples/standalone_rgb8.jp2' },
  { file: 'test-samples/standalone_gray8.j2k' },
  // Large JPEG 2000s decode their code blocks in shares across the codec
  // pool; forced here for the small samples, against the same goldens.
  { file: 'test-samples/standalone_rgb8.jp2', note: 'code-block shares', split: 'jp2' },
  { file: 'test-samples/standalone_gray8.j2k', note: 'code-block shares', split: 'jp2' },
  { file: 'test-samples/scientific/synthetic-ct-jpeg2000.dcm', note: 'code-block shares', split: 'jp2' },
  // Scientific containers.
  { file: 'test-samples/scientific/synthetic-gradient.fits' },
  { file: 'test-samples/scientific/synthetic-gradient-rice.fits.fz' },
  { file: 'test-samples/scientific/synthetic-gradient-rice.fits.fz', note: 'tile bands', split: 'fits' },
  { file: 'test-samples/scientific/synthetic-ct.dcm' },
  { file: 'test-samples/scientific/synthetic-ct-jpeg2000.dcm' },
  { file: 'test-samples/scientific/synthetic-temperature.nc' },
  { file: 'test-samples/scientific/synthetic-temperature-nc4.nc' },
  { file: 'test-samples/scientific/synthetic-stack.czi' },
  { file: 'test-samples/scientific/synthetic-stack.nd2' },
  { file: 'test-samples/scientific/synthetic-stack.lif' },
  { file: 'test-samples/scientific/synthetic-object.lof' },
  { file: 'test-samples/scientific/las-x-project/project.xlef', note: 'a project of several files' },
  { file: 'test-samples/scientific/synthetic-flim.sdt' },
  // Layered documents.
  { file: 'test-samples/e2e/pattern.psd' },
  { file: 'test-samples/e2e/pattern.ora' },
  { file: 'test-samples/e2e/pattern.kra' },
];

const GOLDEN_PATH = path.resolve('test/web/goldens/format-matrix.json');
const UPDATE = process.env.UPDATE_FORMAT_GOLDENS === '1';
const STRICT = process.env.FORMAT_MATRIX_STRICT === '1';
/** Largest allowed difference of one 8x8 block-mean channel (0-255). */
const RENDER_TOLERANCE = 3;
const GRID = 8;

type Golden = {
  decoded: { width: number; height: number; channels: number; isFloat: boolean; sourceNumericType?: string; typeMax: unknown; region: unknown };
  rendered: { width: number; height: number; sha256: string; grid: number[] };
};

function readGoldens(): Record<string, Golden> {
  return fs.existsSync(GOLDEN_PATH) ? JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) : {};
}

/** Reduces a PNG capture (decoded in the page) to a SHA-256 and block means. */
async function summarizeCapture(page: Page, png: string) {
  return page.evaluate(async ({ png, grid }) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + png;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    const means: number[] = [];
    for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
      const x0 = Math.floor(gx * width / grid), x1 = Math.max(x0 + 1, Math.floor((gx + 1) * width / grid));
      const y0 = Math.floor(gy * height / grid), y1 = Math.max(y0 + 1, Math.floor((gy + 1) * height / grid));
      const sum = [0, 0, 0, 0];
      let count = 0;
      for (let y = y0; y < Math.min(y1, height); y++) for (let x = x0; x < Math.min(x1, width); x++) {
        const i = (y * width + x) * 4;
        for (let c = 0; c < 4; c++) sum[c] += data[i + c];
        count++;
      }
      for (let c = 0; c < 4; c++) means.push(Math.round(sum[c] / Math.max(1, count)));
    }
    return { width, height, sha256, grid: means };
  }, { png, grid: GRID });
}

/** Rounds floats so goldens are stable across platforms' last-bit differences. */
function canonical(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) && !Number.isInteger(value) ? Number(value.toPrecision(6)) : value;
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !['roiId', 'id', 'name', 'src', 'uri', 'label', 'roi', 'source'].includes(key))
      .map(([key, entry]) => [key, canonical(entry)]));
  }
  return value;
}

const collected: Record<string, Golden> = {};

test.describe('format matrix', () => {
  test.describe.configure({ mode: 'parallel' });

  test.afterAll(() => {
    if (!UPDATE) return;
    // Workers each hold a subset; merge into the file rather than replacing it.
    const merged = { ...readGoldens(), ...collected };
    const ordered = Object.fromEntries(FORMAT_CASES.filter(c => merged[c.file] && !c.split).map(c => [c.file, merged[c.file]]));
    fs.mkdirSync(path.dirname(GOLDEN_PATH), { recursive: true });
    fs.writeFileSync(GOLDEN_PATH, JSON.stringify(ordered, null, 1) + '\n');
  });

  for (const testCase of FORMAT_CASES) {
    test(`${path.basename(testCase.file)} decodes and renders${testCase.note ? ` (${testCase.note})` : ''}`, async ({ page }) => {
      test.setTimeout(90_000);
      expect(fs.existsSync(testCase.file), `${testCase.file} is missing; see the fixture scripts`).toBe(true);
      await captureViewerMessages(page);
      const problems = collectProblems(page);
      const shareLogs: string[] = [];
      if (testCase.split) {
        await page.addInitScript(() => {
          (globalThis as any).__tiffVisualizerJp2SharesMinBytes = 0;
          (globalThis as any).__tiffVisualizerFitsBandsMinBytes = 0;
        });
        page.on('console', message => { if (/JPEG 2000 code blocks decoded|FITS tiles decoded in/.test(message.text())) shareLogs.push(message.text()); });
      }
      const { inspect } = await openInViewer(page, testCase.file);
      if (testCase.split) expect(shareLogs, 'the pool path ran').toHaveLength(1);
      const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
      // A capture taken while a second render pass is pending can differ; take
      // it until two in a row agree.
      let capture = await automation(page, 'capture');
      let summary = await summarizeCapture(page, capture.png);
      for (let attempt = 0; attempt < 5; attempt++) {
        await page.waitForTimeout(100);
        capture = await automation(page, 'capture');
        const next = await summarizeCapture(page, capture.png);
        if (next.sha256 === summary.sha256) break;
        summary = next;
      }
      const actual: Golden = {
        // Round-trip through JSON as the golden file does (-0 and undefined).
        decoded: JSON.parse(JSON.stringify(canonical({
          width: inspect.width, height: inspect.height, channels: inspect.channels,
          isFloat: inspect.isFloat, sourceNumericType: inspect.sourceNumericType, typeMax: inspect.typeMax, region: region.rows,
        }))) as Golden['decoded'],
        rendered: summary,
      };
      expect(problems, 'no page or console errors').toEqual([]);
      const distinct = new Set();
      for (let i = 0; i < actual.rendered.grid.length; i += 4) distinct.add(actual.rendered.grid.slice(i, i + 3).join(','));
      expect(distinct.size, 'the rendered image is not a single flat colour').toBeGreaterThan(1);

      if (UPDATE) { if (!testCase.split) collected[testCase.file] = actual; return; }
      const golden = readGoldens()[testCase.file];
      expect(golden, `no golden for ${testCase.file}; run with UPDATE_FORMAT_GOLDENS=1 after checking the output`).toBeTruthy();
      expect(actual.decoded).toEqual(golden.decoded);
      expect([actual.rendered.width, actual.rendered.height]).toEqual([golden.rendered.width, golden.rendered.height]);
      if (STRICT) expect(actual.rendered.sha256).toBe(golden.rendered.sha256);
      const worst = actual.rendered.grid.reduce((max, value, i) => Math.max(max, Math.abs(value - golden.rendered.grid[i])), 0);
      expect(worst, 'rendered 8x8 block means differ from the golden').toBeLessThanOrEqual(RENDER_TOLERANCE);
    });
  }
});
