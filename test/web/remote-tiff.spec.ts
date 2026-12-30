import { test, expect, type Page } from '@playwright/test';
import { buildSync } from 'esbuild';
import fs from 'node:fs';
import path from 'path';
import { largeIndexFixture } from '../lib/large-index-tiff.js';
import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

// The page's service worker would fetch past the routes below.
test.use({ serviceWorkers: 'block' });

const REMOTE = 'https://tiff.test/';

/** Serve the sample files as a bucket would: byte ranges only. */
async function serveRanges(page: Page, busy = 0, fixture?: Buffer) {
  const requested: number[] = [];
  await page.route(REMOTE + '**', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' };
    if (route.request().method() === 'OPTIONS') { return route.fulfill({ status: 204, headers }); }
    if (requested.length && busy-- > 0) { return route.fulfill({ status: 503, headers }); }
    const source = fixture ?? fs.readFileSync(path.resolve('test-samples', path.basename(new URL(route.request().url()).pathname)));
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? '')!;
    const end = Math.min(Number(to), source.length - 1);
    requested.push(end - Number(from) + 1);
    await route.fulfill({ status: 206, body: source.subarray(Number(from), end + 1),
      headers: { ...headers, 'content-range': `bytes ${from}-${end}/${source.length}` } });
  });
  return requested;
}

async function describeView(page: Page) {
  const inspect = await automation(page, 'inspect');
  const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
  // A second render pass can still be pending; wait for two equal captures.
  let png = '';
  for (let attempt = 0; attempt < 10; attempt++) {
    const next = (await automation(page, 'capture')).png as string;
    if (next === png) { break; }
    png = next;
    await page.waitForTimeout(100);
  }
  const { width, height, channels, isFloat, sourceNumericType, typeMax } = inspect;
  const rows = region.rows.map(({ roiId, id, name, source, fileName, ...row }: Record<string, unknown>) => row);
  return { view: { width, height, channels, isFloat, sourceNumericType, typeMax, rows }, png };
}

// One file per codec module, colour layout and page structure.
for (const name of ['house.tif', 'jpeg_ycbcr_tiled.tif', 'jpeg_ycbcr_422_w40.tif', 'jpeg_rgb_nir_tiled.tif', 'ojpeg_tables.tif', 'palette_zstd.tif', 'palette_lzw_tiled.tif',
  'cmyk.tif', 'ccitt_tiled_g4.tif', 'webp_rgb.tif', 'jxl_u16.tif', 'jp2_aperio_ycbcr.tif', 'lerc_masked_f32.tif', 'lzma_rgba_u16_pages.tif',
  'zstd_tiled_sparse_u16.tif', 'gray_u32.tif', 'orientation_tag6.tif', 'subifd_pyramid_rgb8_bigtiff.tif', 'cog_utm_scaled.tif', 'ome_3ch_z.ome.tif']) {
  test(`${name} looks the same from a URL as from disk`, async ({ page }) => {
    await captureViewerMessages(page);
    const problems = collectProblems(page);
    const fallbacks: string[] = [];
    page.on('console', message => { if (/geotiff\.js:|region could not/.test(message.text())) { fallbacks.push(message.text()); } });
    await serveRanges(page);
    await openInViewer(page, path.join('test-samples', name));
    const local = await describeView(page);
    await page.goto('/?source=' + encodeURIComponent(REMOTE + name), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
    const remote = await describeView(page);
    expect(remote.view).toEqual(local.view);
    expect(remote.png === local.png, 'the pictures are identical').toBe(true);
    expect(problems).toEqual([]);
    expect(fallbacks).toEqual([]);
  });
}

test('a verified initial range covers the directory and all pixels of a small TIFF', async ({ page }) => {
  const name = 'deflate_pred3_f32.tif';
  const requested = await serveRanges(page);
  await page.goto('/?source=' + encodeURIComponent(REMOTE + name), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('body')).toHaveClass(/ready/);
  expect(requested).toEqual([fs.statSync(path.resolve('test-samples', name)).size]);
});

test('a host reads for the viewer from a server without CORS headers', async ({ page }) => {
  const asked: string[] = [];
  await page.route(REMOTE + '**', route => route.fulfill({ status: 206, body: 'x', headers: { 'access-control-allow-origin': 'https://elsewhere.test' } }));
  // Stands in for the VS Code host, which answers with the file's own bytes.
  await page.exposeFunction('__hostRange', (url: string, offset: number, length: number) => {
    asked.push(url);
    const source = fs.readFileSync(path.resolve('test-samples', path.basename(new URL(url).pathname)));
    const part = source.subarray(offset, offset + length);
    return { base64: part.toString('base64'), contentRange: `bytes ${offset}-${offset + part.length - 1}/${source.length}` };
  });
  await page.addInitScript(() => {
    new MutationObserver((_records, observer) => {
      const meta = document.getElementById('image-preview-settings');
      if (!meta) { return; }
      meta.dataset.settings = JSON.stringify({ ...JSON.parse(meta.dataset.settings!), remoteRangeHost: true });
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
    window.addEventListener('__testViewerMessage', async event => {
      const message = (event as CustomEvent).detail;
      if (message.type !== 'remoteRangeRequest') { return; }
      const { base64, contentRange } = await (window as any).__hostRange(message.url, message.offset, message.length);
      window.postMessage({ type: 'remoteRangeResult', id: message.id, status: 206, contentRange,
        bytes: Uint8Array.from(atob(base64), c => c.charCodeAt(0)) }, location.origin);
    });
  });
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/cog_utm_scaled.tif');
  const local = await describeView(page);
  await page.goto('/?source=' + encodeURIComponent(REMOTE + 'cog_utm_scaled.tif'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  expect(await describeView(page)).toEqual(local);
  expect(new Set(asked)).toEqual(new Set([REMOTE + 'cog_utm_scaled.tif']));
});

test('a saved measurement region does not stop a reloaded page', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await openInViewer(page, 'test-samples/house.tif');
  await automation(page, 'region', { x: 3, y: 4, width: 20, height: 10 });
  await page.waitForTimeout(400); // The state is saved shortly after the edit.
  await openInViewer(page, 'test-samples/house.tif');
  expect((await automation(page, 'measurements')).rois).toHaveLength(1);
  expect(problems).toEqual([]);
});

test('a server that is briefly busy does not stop a remote TIFF from opening', async ({ page }) => {
  await captureViewerMessages(page);
  await serveRanges(page, 2);
  await page.goto('/?source=' + encodeURIComponent(REMOTE + 'house.tif'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
});

for (const [width, height] of [[17, 19], [256, 256]]) {
  // The larger tile visits every uint16 value (199 is coprime with 65536).
  test(`remote scalar GPU tiles preserve display pixels and original picker values (${width}×${height})`, async ({ page }) => {
    const bundle = buildSync({ entryPoints: [path.resolve('media/modules/tiff-processor.ts')], bundle: true,
      write: false, format: 'iife', globalName: 'RemoteTileTest', platform: 'browser', target: 'chrome100', logLevel: 'silent' }).outputFiles[0].text;
    await page.addScriptTag({ content: bundle });
    const result = await page.evaluate(async ({ width, height }) => {
      const settings = { gpuAcceleration: true, normalization: { autoNormalize: true, gammaMode: false },
        gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, displayColormap: 'none', nanColor: 'black' };
      const processor = new (window as any).RemoteTileTest.TiffProcessor({ settings }, null);
      processor._sourceBuffer = new ArrayBuffer(1);
      const data = Float32Array.from({ length: width * height }, (_, i) => i * 199 % 65536);
      processor.rawTiffData = { ifd: { t258: 16, t339: 1, t277: 1 }, data };
      processor._lastStatistics = { min: 0, max: 65535 };
      processor._gdalNodata = 0;
      processor._decodeRegionRaw = async () => ({ width, height, channels: 1, sampleFormat: 1, bitsPerSample: 16, data });
      const rect = { x: 0, y: 0, width, height };
      const graphicsAvailable = !!document.createElement('canvas').getContext('webgl2');
      const cpu = await processor.renderRegion(0, rect);
      const gpu = await processor.renderRegionCanvas(0, rect);
      const pixels = gpu instanceof ImageData ? gpu.data : gpu.getContext('2d').getImageData(0, 0, width, height).data;
      const differences = Array.from(cpu.data as Uint8ClampedArray).filter((value, i) => value !== pixels[i]).length;
      const original = processor._readCachedPagePixel(0, 10, 10);
      settings.gpuAcceleration = false;
      const fallback = await processor.renderRegionCanvas(0, rect);
      return { graphicsAvailable, differences, backend: gpu instanceof ImageData ? 'cpu' : gpu.dataset.renderBackend, original,
        expected: String(data[10 * width + 10]), fallback: fallback instanceof ImageData };
    }, { width, height });
    expect(result.backend).toBe(result.graphicsAvailable ? 'webgl' : 'cpu');
    expect(result.differences).toBe(0);
    expect(result.original).toBe(result.expected);
    expect(result.fallback).toBe(true);
  });
}

test('streams the massive remote COG through lazy indices and bounded requests', async ({ page }) => {
  test.setTimeout(120_000);
  const live = process.env.TIFF_REMOTE_SAMPLE;
  const requested = live ? null : await serveRanges(page, 0, largeIndexFixture(true));
  const messages: string[] = [];
  page.on('console', message => messages.push(message.text()));
  await page.addInitScript(() => localStorage.setItem('scientific-image-visualizer.webview-state', JSON.stringify({ scale: 4, offsetX: 200, offsetY: 300 })));
  await page.goto('/?source=' + encodeURIComponent(live || REMOTE + 'large-index.tif'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.pyramid-scene')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#web-status-zoom')).toHaveText('Whole Image');
  const fit = await page.locator('.pyramid-scene').boundingBox();
  expect(fit!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(fit!.height).toBeLessThanOrEqual(page.viewportSize()!.height - 92);
  if (requested) {
    // The tooltip drops its tile count once the entire overview has painted.
    await expect(page.locator('.dataset-resolution')).toHaveAttribute('title', /^Scene overview: 1\/64\./, { timeout: 60_000 });
    expect(requested[0]).toBeLessThanOrEqual(16 * 1024);
    expect(requested.length).toBeGreaterThan(1);
    expect(requested.reduce((sum, size) => sum + size, 0)).toBeLessThan(1024 * 1024);
  }
  // Read a screenshot: the overview may own a WebGL context, so asking that
  // canvas for a 2D context would return null even when its pixels are visible.
  const screenshot = await page.locator('.pyramid-base').screenshot();
  expect(await page.evaluate(async bytes => {
    const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    image.close();
    return pixels.some((value, index) => index % 4 !== 3 && value !== pixels[0]);
  }, Array.from(screenshot))).toBe(true);
  expect(messages.some(text => text.includes('[RangedTIFF] Read'))).toBe(true);
  await expect(page.locator('.pyramid-base')).toBeVisible();
  await expect(page.locator('.pyramid-gpu')).toHaveCount(0);
  expect(messages.filter(text => /Could not start workers|needs geotiff.js|region could not be read|render failure/.test(text))).toEqual([]);
  await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/);
  await expect(page.locator('#web-status-size')).not.toContainText('overview');
  await page.getByRole('tab', { selected: true }).getByTitle(/^Close /).click();
  await expect(page.locator('#web-empty-state')).toBeVisible();
  await expect(page.locator('.pyramid-scene')).toHaveCount(0);
});

test('RGB band mapping preserves original samples', async ({ page }) => {
  const bundle = buildSync({ stdin: { contents: `export { TiffProcessor } from './media/modules/tiff-processor';`, resolveDir: process.cwd() }, bundle: true,
    write: false, format: 'iife', globalName: 'TileTest', platform: 'browser', target: 'chrome100', logLevel: 'silent' }).outputFiles[0].text;
  await page.addScriptTag({ content: bundle });
  const result = await page.evaluate(async () => {
    const { TiffProcessor } = (window as any).TileTest;
    const settings = { gpuAcceleration: true, normalization: { autoNormalize: false, gammaMode: false, min: 0, max: 255 }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, displayColormap: 'none', nanColor: 'black' };
    const processor = new TiffProcessor({ settings }, null);
    processor._sourceBuffer = new ArrayBuffer(1);
    const width = 8, height = 8, data = Float32Array.from({length: width*height*5}, (_,i) => i%5*40 + Math.floor(i/5)%31);
    processor.rawTiffData = { ifd: { t258: 8, t339: 1, t277: 5, t262: 1 }, data };
    processor._extraSamplesAreAlpha = false;
    processor._decodeRegionRaw = async () => ({ width,height,channels:5,sampleFormat:1,bitsPerSample:8,data });
    const selected = processor.setDisplayRgbBands([4,1,3]);
    const rect = { x:0,y:0,width,height }, cpu = await processor.renderRegion(0,rect);
    const first=Array.from(cpu.data.slice(0,4));
    processor.setDisplayBand(2);
    return {selected,first,scalarAgain:processor.displayRgbBands===null,source:Array.from(data.slice(0,5))};
  });
  expect(result).toEqual({selected:true,first:[160,40,120,255],scalarAgain:true,source:[0,40,80,120,160]});
});
