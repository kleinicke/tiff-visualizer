/** Exercise the real worker bundle and orchestration, including transfers and cancellation. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const workers = [];
const nativeFetch = global.fetch;
let jobs = 0;
let afterDispatch;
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
 postMessage(data, transfer) {
  if (data.blob) {
   jobs++;
   assert.equal(data.blob.byteLength, new Uint32Array(data.counts).reduce((a, b) => a + b, 0), 'transfer only the requested compressed strips');
  }
  this.worker.postMessage(data, transfer);
  if (data.blob) afterDispatch?.();
 }
 addEventListener(_type, callback) { this.listeners.add(callback); }
 removeEventListener(_type, callback) { this.listeners.delete(callback); }
 terminate() { this.worker.terminate(); }
}
// Exercise the entire file-backed compressed path without a 256 MiB fixture.
async function fileDetail(wasm) {
 const path = require('node:path');
 const { tryFilePreview, readFileRegion } = await import('../out/media/modules/file-tiff-preview.js');
 const { selectFile, selectedFile } = await import('../out/media/modules/selected-file.js');
 const { wideTiff } = require('./lib/wide-tiff.js');
 const { startRawPreview, readRawRegion } = require('./lib/source-push.js').loadSourcePush();
 const { tryParallelTiffDetail, tryStreamingStripParallelDecode } =
  await import('../out/media/modules/strip-parallel-decode.js');
 const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'file-detail-'));
 const resource = { scheme: 'file', fsPath: path.join(directory, 'wide.tif') };
 const worker = size => startRawPreview(resource, size, path.resolve('media/wasm/tiff-wasm.wasm')).result;
 const deflate = bytes => require('node:zlib').deflateSync(bytes, { level: 0 });
 const literals = bytes => {
  const packed = new Uint8Array(bytes.length + Math.ceil(bytes.length / 128));
  for (let i = 0, pos = 0; i < bytes.length; i += 128, pos += 129) {
   packed[pos] = Math.min(128, bytes.length - i) - 1;
   packed.set(bytes.subarray(i, i + 128), pos + 1);
  }
  return packed;
 };
 try {
  for (const [bits, le, compression, encode] of [[8, true, 8, deflate], [16, false, 32946, deflate], [16, true, 32773, literals]]) {
   const { bytes, sample, max } = wideTiff(bits, true, le, 32769, 97, { compression, encode });
   fs.writeFileSync(resource.fsPath, bytes);
   const { layout, data, min, max: high, head } = await worker(bytes.length);
   selectFile('blob:test', new Blob([bytes]));
   const local = await tryFilePreview(selectedFile('blob:test').source, wasm);
   selectFile();
   assert.ok(local?.layout.compressed);
   assert.deepEqual(local.preview.data, data);
   assert.equal(local.preview.min, min);
   assert.equal(local.preview.max, high);
   const rawPreview = { head, pixels: new Uint8Array(data.buffer), min, max: high, token: 'test' };
   const { preview } = await tryStreamingStripParallelDecode({ rawPreview, whenAvailable: async () => {} }, wasm);
   assert.equal(preview.compression, compression);
   assert.equal(preview.min, 0);
   assert.equal(preview.max, max);
   const reference = wasm.tiff_preview_header(bytes);
   assert.equal(preview.allTagsJson, reference.all_tags_json);
   assert.equal(preview.pageDirectoryJson, reference.page_directory_json);
   assert.equal(local.preview.allTagsJson, preview.allTagsJson);
   assert.equal(local.preview.pageDirectoryJson, preview.pageDirectoryJson);
   reference.free();
   const step = wasm.tiff_preview_reduction(bytes);
   for (let i = 0; i < data.length; i++) {
    assert.equal(data[i], sample((i % preview.width) * step, Math.floor(i / preview.width) * step));
   }
   for (const rect of [{ x: 7, y: 1, width: 1, height: 1 }, { x: 32760, y: 29, width: 9, height: 68 }]) {
    const file = { size: bytes.length, read: () => readRawRegion(resource, layout, rect) };
    const part = await tryParallelTiffDetail(head.buffer, wasm, rect, undefined, file);
    assert.deepEqual(part.data, Float32Array.from({ length: rect.width * rect.height },
     (_, i) => sample(rect.x + i % rect.width, rect.y + Math.floor(i / rect.width))));
    const localDetail = await readFileRegion(local.layout, rect);
    assert.deepEqual(localDetail.data, part.data);
    const workerClass = global.Worker;
    try {
     global.Worker = undefined;
     const serial = await readFileRegion(local.layout, rect);
     assert.deepEqual(serial.data, part.data, 'workerless zoom must still use the original samples');
    } finally { global.Worker = workerClass; }
    const short = { ...file, read: async () => new Uint8Array(8) };
    assert.equal(await tryParallelTiffDetail(head.buffer, wasm, rect, undefined, short), null);
   }
   fs.appendFileSync(resource.fsPath, 'x');
   assert.equal(await readRawRegion(resource, layout, { x: 1, y: 0, width: 1, height: 1 }), undefined);
  }
  const compact = wideTiff(8, true);
  fs.writeFileSync(resource.fsPath, compact.bytes);
  assert.equal(await worker(compact.bytes.length), null, 'high-ratio Deflate stays parallel');
 } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
async function main() {
 global.Worker = BrowserWorker;
 global.fetch = async url => String(url).endsWith('stripDecodeWorker.bundle.js')
  ? new Response(fs.readFileSync('media/stripDecodeWorker.bundle.js')) : nativeFetch(url);
 const module = await WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm'));
 global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: Promise.resolve(module) };
 const wasm = await import('../media/wasm/tiff-wasm.js');
 await wasm.default({ module_or_path: module });
 const { tryParallelTiffDetail } = await import('../out/media/modules/strip-parallel-decode.js');
 // Small normal fixture covers the protocol without making CI allocate a large image.
 // Optional real sample additionally exercises floating-point predictor 3 on 400 MP.
 const files = ['test-samples/pred_ref_f32.tif', 'test-samples/deflate_pred3_f32.tif', 'test-samples/zstd_pred3_f32.tif', process.env.TIFF_LARGE_SAMPLE].filter(file => file && fs.existsSync(file));
 if (!files.length) throw new Error('No detail fixture');
 let checked = 0;
 for (const file of files) {
  const bytes = fs.readFileSync(file);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const plan = wasm.tiff_float_strip_plan(bytes);
  if (!plan || plan.tile_width || plan.sample_format !== 3 || plan.bits_per_sample !== 32 || plan.channels !== 1) {
   plan?.free(); continue;
  }
  const decoder = new wasm.TiffRegionDecoder(bytes);
  const count = Math.ceil(plan.height / plan.rows_per_strip);
  const indices = [...new Set([0, Math.floor(count / 2), count - 1])];
  for (const concurrency of [1, 2, 4, 8]) {
   const requests = Array.from({ length: concurrency }, (_, index) => {
    const y = indices[index % indices.length] * plan.rows_per_strip;
    return { x: 0, y, width: plan.width, height: Math.min(plan.rows_per_strip, plan.height - y) };
   });
   const results = await Promise.all(requests.map(rect => tryParallelTiffDetail(buffer, wasm, rect)));
   results.forEach((result, index) => {
    const rect = requests[index];
    assert.ok(result);
    const reference = decoder.decode(0, rect.x, rect.y, rect.width, rect.height);
    assert.deepEqual(result.data, reference.take_data_as_f32(), `${file}: ${concurrency} concurrent regions`);
    reference.free(); checked++;
   });
  }
  const rect = { x: 0, y: 0, width: plan.width, height: Math.min(plan.rows_per_strip, plan.height) };
  const before = jobs;
  assert.equal(await tryParallelTiffDetail(buffer, wasm, rect, AbortSignal.abort()), null);
  assert.equal(jobs, before, 'cancelled work is never dispatched');
  const crop = { ...rect, x: 1, width: rect.width - 1 };
  const cropped = await tryParallelTiffDetail(buffer, wasm, crop);
  const reference = decoder.decode(0, crop.x, crop.y, crop.width, crop.height);
  assert.deepEqual(cropped.data, reference.take_data_as_f32(), file + ': horizontal crop');
  reference.free();
  assert.equal(await tryParallelTiffDetail(buffer, wasm, { ...rect, height: plan.height + 1 }), null,
   'out-of-image requests must fall back');
  if (count > 1 && plan.compression !== 1 && plan.rows_per_strip * plan.width * 2 <= 8_000_000) {
   // Cross from the penultimate strip into the potentially short final one.
   const patch = { x: 2, y: (count - 1) * plan.rows_per_strip - 1, width: plan.width - 3, height: 2 };
   const two = await tryParallelTiffDetail(buffer, wasm, patch);
   assert.equal(two.blocksDecoded, 2);
   const full = decoder.decode(0, patch.x, patch.y, patch.width, patch.height);
   assert.deepEqual(two.data, full.take_data_as_f32(), file + ': two adjacent strips with crop');
   full.free();
  }
  if (plan.compression === 1 && plan.predictor === 1 && plan.little_endian) {
   assert.equal(jobs, before, 'a raw crop needs no worker');
   const pick = await tryParallelTiffDetail(buffer, wasm, { x: 1, y: 0, width: 1, height: 1 });
   assert.equal(pick.data.buffer.byteLength, 4);
   const value = pick.data[0];
   pick.data[0] = 999;
   const again = await tryParallelTiffDetail(buffer, wasm, { x: 1, y: 0, width: 1, height: 1 });
   assert.equal(again.data[0], value, 'the returned samples do not alias the source');
   decoder.free(); plan.free();
   continue;
  }
  const controller = new AbortController();
  afterDispatch = () => controller.abort();
  const cancelled = await tryParallelTiffDetail(buffer, wasm, rect, controller.signal);
  afterDispatch = undefined;
  assert.ok(controller.signal.aborted, 'cancel only after dispatch');
  assert.equal(cancelled, null, 'cancellation after dispatch drops the result');
  decoder.free(); plan.free();
 }
 await fileDetail(wasm);
 assert.ok(checked > 0);
 assert.ok(workers.length <= 4, 'detail pool remains bounded');
 console.log(`Detail workers: ${checked} regions identical, concurrency 1/2/4/8, cancellation and fallback passed`);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
 global.fetch = nativeFetch;
 await Promise.all(workers.map(worker => worker.terminate()));
});
