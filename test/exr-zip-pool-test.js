/**
 * The EXR ZIP pool (decodeExrZipBlocks) splits a float scanline EXR into
 * block ranges across workers. Through the real worker bundle, its samples
 * must be byte-identical to the single-threaded decode (NaN included) and its
 * min/max must be the finite-only range of those samples. For several
 * channels, each range interleaves the channels decode_exr_fast displays
 * (here R, G, B, A of A/B/G/R/Z, and of half A/B/G/R plus a u32 id), and the
 * ranges' display ranges merge into that decode's range.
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
/** The blocks at `offsets`, joined as a plan without offsets carries them. */
function joinBlocks(file, offsets, counts) {
 assert.equal(offsets.length, counts.length, 'every block has an offset in the file');
 const joined = new Uint8Array(counts.reduce((sum, count) => sum + count, 0));
 for (let i = 0, at = 0; i < counts.length; at += counts[i], i++) joined.set(file.subarray(offsets[i], offsets[i] + counts[i]), at);
 return joined;
}
/** File, OpenEXR compression id, rows per block, blocks side by side. */
const BLOCK_FILES = [
 ['test-samples/exr_piz_rgbz.exr', 4, 32, 1],
 ['test-samples/exr_pool_dwaa.exr', 8, 32, 1],
 ['test-samples/exr_pool_tiled.exr', 3, 64, 17],
];
// Exercise the shipped SIMD predictor and its scalar tail against bytes
// encoded here. Both whole and pooled decodes use the same Rust predictor.
function checkZipBoundaries(wasm) {
 const { deflateSync } = require('node:zlib');
 for (let width = 17; width <= 64; width++) {
  const block = Buffer.alloc(width * 4);
  for (let i = 0; i < width; i++) block.writeFloatLE((i % 7 - 3) * 0.125, i * 4);
  const coded = Buffer.alloc(block.length);
  for (let i = 0; i < block.length; i++) coded[(i >> 1) + (i % 2) * (block.length / 2)] = block[i];
  for (let i = coded.length - 1; i > 0; i--) coded[i] = coded[i] - coded[i - 1] + 128;
  const zipped = deflateSync(coded);
  assert.ok(zipped.length < block.length);
  // A raw middle block must neither consume nor seed a predictor carry.
  const blob = Buffer.concat([zipped, block, zipped]);
  const counts = Uint32Array.of(zipped.length, block.length, zipped.length);
  const actual = wasm.decode_exr_zip_f32_blocks(blob, counts, Uint32Array.of(1, 1, 1), width);
  const bytes = Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength);
  assert.deepEqual(bytes, Buffer.concat([block, block, block]), `EXR ZIP at width ${width}`);
 }
}

async function main() {
 global.Worker = BrowserWorker;
 global.fetch = async url => String(url).endsWith('stripDecodeWorker.bundle.js')
  ? new Response(fs.readFileSync('media/stripDecodeWorker.bundle.js')) : nativeFetch(url);
 const module = await WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm'));
 global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: Promise.resolve(module) };
 const wasm = await import('../media/wasm/tiff-wasm.js');
 await wasm.default({ module_or_path: module });
 checkZipBoundaries(wasm);
 const { decodeExrZipBlocks } = await import('../out/media/modules/strip-parallel-decode.js');

 const file = 'test-samples/exr_zip_pool_f32.exr';
 const bytes = new Uint8Array(fs.readFileSync(file));
 const plan = wasm.exr_zip_f32_plan(bytes);
 assert.ok(plan, `${file}: not eligible for the EXR ZIP pool`);
 // The planner locates the blocks in the file instead of copying them.
 const fileOffsets = plan.offsets;
 assert.equal(fileOffsets.length, plan.counts.length, `${file}: block offsets in the file`);
 const blockPlan = {
  width: plan.width,
  height: plan.height,
  dataY: plan.data_y,
  counts: plan.counts,
  yCoordinates: plan.y_coordinates,
  compressed: new Uint8Array(bytes),
  offsets: fileOffsets,
 };
 const decoded = await decodeExrZipBlocks(blockPlan);
 assert.equal(blockPlan.compressed.length, 0, `${file}: the plan still holds the file after dispatch`);
 // Blocks joined beforehand decode the same.
 const joinedPlan = { ...blockPlan, compressed: joinBlocks(bytes, fileOffsets, plan.counts), offsets: undefined };
 plan.free();
 assert.ok(decoded, `${file}: pool declined the plan`);
 const decodedJoined = await decodeExrZipBlocks(joinedPlan);
 assert.ok(decodedJoined && Buffer.from(decodedJoined.data.buffer).equals(Buffer.from(decoded.data.buffer)),
  `${file}: joined blocks decode differently from blocks read in place`);
 // Each worker's range split into several small jobs, two in flight.
 const smallJobs = { ...joinedPlan, compressed: joinBlocks(bytes, fileOffsets, joinedPlan.counts), jobBytes: 16 * 4 * blockPlan.width };
 const decodedSmall = await decodeExrZipBlocks(smallJobs);
 assert.ok(decodedSmall && Buffer.from(decodedSmall.data.buffer).equals(Buffer.from(decoded.data.buffer))
  && Object.is(decodedSmall.min, decoded.min) && Object.is(decodedSmall.max, decoded.max),
  `${file}: one-block jobs decode differently from whole ranges`);
 assert.ok(decoded.workers >= 2, `${file}: decoded on ${decoded.workers} worker(s)`);

 const reference = wasm.decode_exr_fast(bytes);
 const expected = reference.take_data_as_f32();
 reference.free();
 assert.equal(decoded.data.length, expected.length, `${file}: sample count`);
 assert.ok(Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength)
  .equals(Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength)), `${file}: samples differ from the whole-file decode`);

 let min = Infinity;
 let max = -Infinity;
 for (const value of expected) {
  if (Number.isFinite(value)) {
   if (value < min) min = value;
   if (value > max) max = value;
  }
 }
 assert.equal(decoded.min, min, `${file}: min`);
 assert.equal(decoded.max, max, `${file}: max`);
 // Several channels, decoded in three block ranges like three workers:
 // float RGBA + Z, and half RGBA + a u32 id channel that is not shown.
 const multiSummaries = [];
 for (const multiFile of ['test-samples/exr_zip_rgbaz_f32.exr', 'test-samples/exr_zip_rgba_half_id.exr']) {
  const multi = new Uint8Array(fs.readFileSync(multiFile));
  const multiPlan = wasm.exr_zip_f32_plan(multi);
  assert.ok(multiPlan, `${multiFile}: not eligible for the EXR ZIP pool`);
  const channelNames = Array.from(multiPlan.channel_names);
  const kinds = multiPlan.channel_kinds;
  const selection = multiPlan.selection;
  const displayed = Array.from(multiPlan.displayed_names);
  const width = multiPlan.width, height = multiPlan.height, dataY = multiPlan.data_y;
  const counts = multiPlan.counts, yCoordinates = multiPlan.y_coordinates;
  const compressed = joinBlocks(multi, multiPlan.offsets, counts);
  multiPlan.free();
  const whole = wasm.decode_exr_fast(multi);
  const wholeData = whole.take_data_as_f32();
  const multiReference = {
   channels: whole.channels, min: whole.data_min, max: whole.data_max,
   names: whole.channel_names_csv.split(','), displayed: whole.displayed_channels_csv.split(','),
   dataType: whole.data_type,
  };
  whole.free();
  assert.deepEqual(channelNames, multiReference.names, `${multiFile}: channel names`);
  assert.deepEqual(displayed, multiReference.displayed, `${multiFile}: displayed channels`);
  // Samples are f32 either way; the type names the displayed channels' source precision.
  const halfShown = Array.from(selection).filter(index => index >= 0).every(index => kinds[index] === 1);
  assert.equal(multiReference.dataType, halfShown ? 1016 : 1015, `${multiFile}: reported precision`);
  assert.equal(halfShown, multiFile.includes('half'), `${multiFile}: fixture precision`);
  assert.equal(selection.length, multiReference.channels, `${multiFile}: displayed channel count`);
  const offsets = [];
  for (let i = 0, at = 0; i < counts.length; i++) { offsets.push(at); at += counts[i]; }
  const cuts = [0, 5, 11, counts.length];
  const parts = [];
  let rangeMin = Infinity, rangeMax = -Infinity;
  for (let r = 0; r < 3; r++) {
   const first = cuts[r], last = cuts[r + 1];
   const blob = compressed.slice(offsets[first], offsets[last - 1] + counts[last - 1]);
   const rows = Uint32Array.from({ length: last - first }, (_, i) => Math.min(16, height - (yCoordinates[first + i] - dataY)));
   const part = wasm.decode_exr_zip_f32_blocks_selected(blob, counts.slice(first, last), rows, width, kinds, selection);
   parts.push(part.take_data());
   rangeMin = Math.min(rangeMin, part.min);
   rangeMax = Math.max(rangeMax, part.max);
   part.free();
  }
  const joined = new Float32Array(parts.reduce((n, part) => n + part.length, 0));
  parts.reduce((at, part) => { joined.set(part, at); return at + part.length; }, 0);
  assert.ok(Buffer.from(joined.buffer).equals(Buffer.from(wholeData.buffer, wholeData.byteOffset, wholeData.byteLength)),
   `${multiFile}: selected samples differ from the whole-file decode`);
  assert.ok(Object.is(rangeMin, multiReference.min) && Object.is(rangeMax, multiReference.max),
   `${multiFile}: range ${rangeMin}..${rangeMax}, whole-file ${multiReference.min}..${multiReference.max}`);
  // One pool worker given the whole image decodes it in several row chunks
  // into one output; the result must not depend on where the chunks fall.
  const allRows = Uint32Array.from(yCoordinates, y => Math.min(16, height - (y - dataY)));
  const worker = new BrowserWorker();
  await new Promise(resolve => { worker.onmessage = resolve; worker.postMessage({ type: 'init', tiffWasmModule: module }); });
  const chunked = await new Promise((resolve, reject) => {
   worker.onmessage = event => event.data.error ? reject(new Error(event.data.error)) : resolve(event.data);
   const blob = compressed.slice();
   worker.postMessage({ id: 1, kind: 'exr-zip', blob: blob.buffer, counts: counts.slice().buffer, rows: allRows.buffer, width,
    kinds: Array.from(kinds), selection: Array.from(selection) }, [blob.buffer]);
  });
  assert.ok(height > 64 * 2, `${multiFile}: too short to span several chunks`);
  assert.ok(Buffer.from(chunked.samples.buffer).equals(Buffer.from(wholeData.buffer, wholeData.byteOffset, wholeData.byteLength)),
   `${multiFile}: a chunked worker range differs from the whole-file decode`);
  assert.ok(Object.is(chunked.min, multiReference.min) && Object.is(chunked.max, multiReference.max),
   `${multiFile}: chunked range ${chunked.min}..${chunked.max}`);
  multiSummaries.push(`${displayed.join('')} of ${channelNames.join('')}`);
 }

 // Every other codec, and tiles, go through the same pool with the part's
 // header: PIZ with half RGB and a float Z with NaN and infinities, and the
 // same picture as DWAA scanlines and as ZIP tiles, in whole ranges and in
 // small jobs.
 const blockSummaries = [];
 for (const [pizFile, codec, lines, across] of BLOCK_FILES) {
 const piz = new Uint8Array(fs.readFileSync(pizFile));
 const pizPlan = wasm.exr_zip_f32_plan(piz);
 assert.ok(pizPlan, `${pizFile}: not eligible for the block pool`);
 assert.equal(pizPlan.compression, codec, `${pizFile}: planned codec`);
 assert.equal(pizPlan.lines_per_block, lines, `${pizFile}: rows per block`);
 assert.equal(pizPlan.blocks_across, across, `${pizFile}: blocks side by side`);
 const pizWhole = wasm.decode_exr_fast(piz);
 const pizExpected = pizWhole.take_data_as_f32();
 const pizRange = [pizWhole.data_min, pizWhole.data_max];
 pizWhole.free();
 const pizBlocks = {
  width: pizPlan.width, height: pizPlan.height, dataY: pizPlan.data_y,
  counts: pizPlan.counts, yCoordinates: pizPlan.y_coordinates, offsets: pizPlan.offsets,
  channelKinds: pizPlan.channel_kinds, selection: pizPlan.selection,
  compression: pizPlan.compression, linesPerBlock: pizPlan.lines_per_block, blocksAcross: pizPlan.blocks_across, header: pizPlan.take_header(),
 };
 pizPlan.free();
 assert.ok(pizBlocks.header.length > 0 && pizBlocks.header.length < 4096, `${pizFile}: headers only, ${pizBlocks.header.length} bytes`);
 for (const jobBytes of [undefined, 256 * 1024]) {
  const pizDecoded = await decodeExrZipBlocks({ ...pizBlocks, compressed: piz.slice(), jobBytes });
  assert.ok(pizDecoded, `${pizFile}: the pool declined the plan`);
  assert.ok(pizDecoded.workers > 1, `${pizFile}: ${pizDecoded.workers} workers`);
  assert.ok(Buffer.from(pizDecoded.data.buffer).equals(Buffer.from(pizExpected.buffer, pizExpected.byteOffset, pizExpected.byteLength)),
   `${pizFile}: pooled samples differ from the whole-file decode (jobBytes ${jobBytes})`);
  assert.ok(Object.is(pizDecoded.min, pizRange[0]) && Object.is(pizDecoded.max, pizRange[1]),
   `${pizFile}: range ${pizDecoded.min}..${pizDecoded.max}, whole-file ${pizRange.join('..')}`);
 }
 // A plan for another codec without its header is declined, never misread as ZIP16.
 if (codec !== 3) assert.equal(await decodeExrZipBlocks({ ...pizBlocks, header: undefined, compressed: piz.slice() }), null);
 blockSummaries.push(pizFile.replace(/^.*exr_|\.exr$/g, ''));
 }

 console.log(`EXR ZIP pool: ${expected.length} samples identical across ${decoded.workers} workers, range ${min}..${max}; `
  + `${multiSummaries.join(', ')} identical in three ranges; ${blockSummaries.join(", ")} identical across workers`);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
 global.fetch = nativeFetch;
 await Promise.all(workers.map(worker => worker.terminate()));
});
