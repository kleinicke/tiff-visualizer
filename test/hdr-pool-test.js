/**
 * Large Radiance HDR files decode as scanline ranges across the strip pool
 * (decodeHdrParallel): the scanlines are planned once, then each worker
 * decodes its own range. Through the real worker bundle the samples must be
 * byte-identical to the single-threaded decode, with the same header values.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const workers = [];
const nativeFetch = global.fetch;
class BrowserWorker {
 constructor() {
  const source = `import { parentPort } from 'node:worker_threads';
   globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
   ${fs.readFileSync('media/stripDecodeWorker.bundle.js', 'utf8')}
   parentPort.on('message', data => self.onmessage({ data }));`;
  this.worker = new Worker(new URL('data:text/javascript;base64,' + Buffer.from(source).toString('base64')));
  this.listeners = new Set();
  this.worker.on('message', data => {
   this.onmessage?.({ data });
   for (const listener of this.listeners) listener({ data });
  });
  this.worker.on('error', error => this.onerror?.(error));
  workers.push(this.worker);
 }
 postMessage(data, transfer) { this.worker.postMessage(data, transfer); }
 addEventListener(_type, callback) { this.listeners.add(callback); }
 removeEventListener(_type, callback) { this.listeners.delete(callback); }
 terminate() { this.worker.terminate(); }
}
async function main() {
 global.Worker = BrowserWorker;
 global.fetch = async url => String(url).endsWith('stripDecodeWorker.bundle.js')
  ? new Response(fs.readFileSync('media/stripDecodeWorker.bundle.js')) : nativeFetch(url);
 const module = await WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm'));
 global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: Promise.resolve(module) };
 const wasm = await import('../media/wasm/tiff-wasm.js');
 await wasm.default({ module_or_path: module });
 const { decodeHdrParallel } = await import('../out/media/modules/strip-parallel-decode.js');

 const file = 'test-samples/hdr_pool_rgb.hdr';
 const bytes = new Uint8Array(fs.readFileSync(file));
 const source = bytes.slice().buffer;
 const decoded = await decodeHdrParallel(source, wasm);
 assert.ok(decoded, `${file}: pool declined the file`);
 assert.ok(decoded.workers >= 2, `${file}: decoded on ${decoded.workers} worker(s)`);
 assert.ok(Buffer.from(source).equals(Buffer.from(bytes)), `${file}: the pool modified its source`);

 const reference = wasm.decode_hdr_fast(bytes);
 const metadata = reference.take_metadata_as_f64();
 const expected = reference.take_data_as_f32();
 const tags = reference.all_tags_json;
 reference.free();
 assert.equal(decoded.width, metadata[0], `${file}: width`);
 assert.equal(decoded.height, metadata[1], `${file}: height`);
 assert.equal(decoded.exposure, metadata[2], `${file}: exposure`);
 assert.equal(decoded.gamma, metadata[3], `${file}: gamma`);
 assert.equal(decoded.allTagsJson, tags, `${file}: header tags`);
 assert.equal(decoded.samples.data.length, expected.length, `${file}: sample count`);
 assert.ok(Buffer.from(decoded.samples.data.buffer, decoded.samples.data.byteOffset, decoded.samples.data.byteLength)
  .equals(Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength)), `${file}: samples differ from the whole-file decode`);

 const { planHdr } = await import('../out/media/modules/hdr-plan.js');
 const prepared = planHdr(bytes, wasm.hdr_scanline_plan);
 assert.ok(prepared);
 const packed = await decodeHdrParallel(source, { ...wasm, hdr_scanline_plan: undefined }, true, prepared);
 assert.ok(!packed.timings.some(t => t.name === 'hdr-plan'), 'should reuse the worker index');
 assert.equal(packed.samples.rgbe.length, decoded.width * decoded.height * 4);
 assert.equal(packed.samples.scales.length, 256);
 assert.equal(packed.allTagsJson, tags);
 const { ImageStatsCalculator } = await import('../out/media/modules/normalization-helper.js');
 assert.deepEqual(packed.samples.range, ImageStatsCalculator.calculateFloatStats(expected, packed.width, packed.height, 3));
 assert.deepEqual(packed.samples.data, expected, 'packed RGBE expands to the very same float samples');
 assert.equal(packed.samples.data, packed.samples.data, 'reuse the materialized raster');
 // Each worker's range split into one-row jobs, two in flight, both carriers.
 for (const packedRows of [false, true]) {
  const rowJobs = await decodeHdrParallel(source, wasm, packedRows, prepared, 1);
  const whole = packedRows ? packed : decoded;
  const got = packedRows ? rowJobs.samples.rgbe : rowJobs.samples.data;
  const want = packedRows ? whole.samples.rgbe : whole.samples.data;
  assert.ok(Buffer.from(got.buffer, got.byteOffset, got.byteLength).equals(Buffer.from(want.buffer, want.byteOffset, want.byteLength)),
   `${file}: one-row jobs decode differently (${packedRows ? 'RGBE' : 'float'})`);
  assert.deepEqual(rowJobs.samples.range, whole.samples.range, `${file}: one-row jobs range`);
 }
 const { HdrProcessor } = await import('../out/media/modules/hdr-processor.js');
 const processor = new HdrProcessor({ settings: {} }, null);
 let accesses = 0;
 processor._lastRaw = {
  width: packed.width, height: packed.height, channels: 3,
  rgbe: packed.samples.rgbe, scales: packed.samples.scales, range: packed.samples.range,
  get data() { accesses++; return packed.samples.data; }
 };
 processor._lastAllTags = [{ name: 'EXPOSURE', value: '2' }];
 const snapshot = processor.captureDecoded();
 processor.resetForNewFile();
 processor._lastAllTags = [];
 snapshot.restore();
 assert.equal(processor._lastAllTags[0].name, 'EXPOSURE');
 const image = processor.activeImage;
 for (const i of [0, 3, 10, Math.floor(expected.length / 6), expected.length / 3 - 1]) {
  const values = Array.from(expected.subarray(i * 3, i * 3 + 3), v => parseFloat(v.toFixed(6))).join(' ');
  assert.equal(image.readPixel(i % packed.width, Math.floor(i / packed.width), packed.width, packed.height), values);
 }
 assert.equal(image.readPixel(packed.width, 0, packed.width, packed.height), '');
 assert.equal(accesses, 0, 'cache and picker must not expand the image');
 processor.settingsManager.settings.normalization = { autoNormalize: true, gammaMode: false };
 processor._webglRenderer = { canRender: () => true, render: (_canvas, params) => {
  assert.equal(params.min, packed.samples.range.min);
  assert.equal(params.max, packed.samples.range.max);
  assert.equal(params.data, packed.samples.rgbe);
  return true;
 } };
 processor.performDeferredRender({ targetCanvas: {}, placeholderImageData: {} });
 assert.equal(accesses, 0, 'auto-normalized GPU rendering must not expand the image');
 assert.equal(image.raster.data, packed.samples.data);

 // Below the size gate the pool declines and the caller decodes whole.
 const small = fs.readdirSync('test-samples').find(name => name.endsWith('.hdr') && name !== 'hdr_pool_rgb.hdr');
 if (small) {
  const smallBytes = fs.readFileSync(`test-samples/${small}`);
  assert.equal(await decodeHdrParallel(smallBytes.buffer.slice(smallBytes.byteOffset, smallBytes.byteOffset + smallBytes.byteLength), wasm), null, `${small}: small file must not use the pool`);
 }
 console.log(`HDR pool: ${expected.length} samples identical across ${decoded.workers} workers`);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
 global.fetch = nativeFetch;
 await Promise.all(workers.map(worker => worker.terminate()));
});
