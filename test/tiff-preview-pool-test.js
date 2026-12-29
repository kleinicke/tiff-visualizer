/**
 * TIFFs too large to display whole open on a bounded preview: a nearest-sample
 * overview plus the full-image finite range. tryParallelTiffPreview decodes it
 * across the strip pool, each worker reading its own tiles; through the real
 * worker bundle it must reproduce decode_tiff_preview exactly (pixels, range,
 * the generated overview directory and the tags).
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
// A single raw strip larger than the preview block budget. Leave the
// untouched sample pages zero-backed and never duplicate the 496 MiB source.
async function rawPreview(wasm, memory) {
 const { tryParallelTiffDetail, tryStreamingStripParallelDecode } =
  await import('../out/media/modules/strip-parallel-decode.js');
 const width = 8321, height = 15625, offset = 256;
 const size = width * height * 4;
 const bytes = new Uint8Array(offset + size);
 const view = new DataView(bytes.buffer);
 const tags = [
  [256, 4, width], [257, 4, height], [258, 3, 32], [259, 3, 1], [262, 3, 1],
  [273, 4, offset], [277, 3, 1], [278, 4, height], [279, 4, size], [339, 3, 3],
 ];
 bytes.set([73, 73, 42, 0, 8, 0, 0, 0, tags.length, 0]);
 tags.forEach(([tag, type, value], i) => {
  const pos = 10 + i * 12;
  view.setUint16(pos, tag, true); view.setUint16(pos + 2, type, true);
  view.setUint32(pos + 4, 1, true); view.setUint32(pos + 8, value, true);
 });
 const prefix = bytes.subarray(0, offset);
 assert.equal(wasm.tiff_preview_reduction(prefix), 4);
 view.setUint16(10 + 3 * 12 + 8, 8, true);
 assert.equal(wasm.tiff_preview_reduction(prefix), 0, 'never split a compressed strip');
 view.setUint16(10 + 3 * 12 + 8, 1, true);
 view.setUint32(10 + 8 * 12 + 8, size - 4, true);
 assert.equal(wasm.tiff_preview_reduction(prefix), 0, 'reject a short strip');
 view.setUint32(10 + 8 * 12 + 8, size, true);
 const pixels = new Float32Array(bytes.buffer, offset);
 pixels[0] = NaN;
 pixels[129 * width + 129] = -500;
 pixels[pixels.length - 1] = 670;
 pixels[1024 * width + 4] = 23.5;
 pixels[64 * width + 7] = Infinity;
 pixels[pixels.length - width + 12] = -0;
 const stream = {
  total: bytes.length, bytes, received: 0, error: null,
  async whenAvailable(end) {
   assert.ok(end <= bytes.length);
   this.received = Math.max(this.received, end);
  },
 };
 const result = await tryStreamingStripParallelDecode(stream, wasm);
 const preview = result?.preview;
 assert.equal(preview?.decodedWith, 'wasm (bounded raw preview)');
 assert.equal(preview.stripCount, 1);
 assert.equal(preview.rowsPerStrip, height);
 assert.equal(preview.min, -500);
 assert.equal(preview.max, 670);
 assert.equal(preview.data.length, Math.ceil(width / 4) * Math.ceil(height / 4));
 const [source] = JSON.parse(preview.pageDirectoryJson);
 assert.equal(source.blockHeight, 64);
 for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 4) {
  assert.ok(Object.is(preview.data[y / 4 * preview.width + x / 4], pixels[y * width + x]));
 }
 for (const [x, y] of [[129, 129], [7, 64], [width - 1, height - 1]]) {
  const point = await tryParallelTiffDetail(bytes.buffer, wasm, { x, y, width: 1, height: 1 });
  assert.equal(point.data[0], pixels[y * width + x]);
  assert.equal(point.data.byteLength, 4);
 }
 const { tryFilePreview, readFileRegion } = await import('../out/media/modules/file-tiff-preview.js');
 const ranges = [];
 const file = {
  parallelReads: 4,
  size: bytes.length,
  async read(start, length, signal) {
   signal?.throwIfAborted();
   assert.ok(length <= 4 * 1024 * 1024);
   return bytes.subarray(start, start + length);
  },
  stream(start, length) {
   const end = start + length;
   ranges.push([start, end]);
   let chunks = 0;
   return new ReadableStream({
    pull(controller) {
     if (start >= end) { controller.close(); return; }
     // Simulate another decoder growing WASM memory during a read.
     if (++chunks === 4) memory.grow(1);
     // Split float samples and rows at different positions each time.
     const next = Math.min(end, start + 65537);
     controller.enqueue(bytes.subarray(start, next));
     start = next;
    },
   });
  },
 };
 const { preview: bounded, layout } = await tryFilePreview(file, wasm);
 assert.equal(ranges.length, 4);
 let cursor = offset;
 for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
  assert.equal(start, cursor);
  assert.ok(end > start);
  cursor = end;
 }
 assert.equal(cursor, bytes.length);
 for (const key of ['min', 'max', 'width', 'height', 'allTagsJson', 'pageDirectoryJson', 'bitsPerSample', 'sampleFormat']) {
  assert.equal(bounded[key], preview[key], key);
 }
 assert.ok(Buffer.from(bounded.data.buffer).equals(Buffer.from(preview.data.buffer)));
 for (const [x, y, w, h] of [[0, 0, 260, 301], [12, height - 1, 1, 1], [width - 100, height - 339, 100, 339]]) {
  const part = await readFileRegion(layout, { x, y, width: w, height: h });
  const result = new Uint8Array(part.data.buffer);
  for (let i = 0; i < h; i++) {
   const at = offset + ((i + y) * width + x) * 4;
   assert.deepEqual(result.subarray(i * w * 4, (i + 1) * w * 4), bytes.subarray(at, at + w * 4));
  }
 }
 // The IDE can return only the selected spans. Exercise the original
 // byte offsets across rows, including a non-finite value and a short read.
 const crop = { x: 3, y: 63, width: 11, height: 3 };
 const packed = await readFileRegion({ ...layout, source: { ...file,
  async readRows(start, stride, row, count) {
   assert.equal(start, offset + (crop.y * width + crop.x) * 4);
   assert.equal(stride, width * 4);
   assert.equal(row, crop.width * 4);
   assert.equal(count, crop.height);
   const result = new Uint8Array(row * count);
   for (let i = 0; i < count; i++) result.set(bytes.subarray(start + i * stride, start + i * stride + row), i * row);
   return result.buffer;
  },
 } }, crop);
 assert.deepEqual(packed.data, (await readFileRegion(layout, crop)).data);
 assert.equal(packed.data[15], Infinity);
 const invalid = { ...layout, source: { ...file, readRows: async () => new ArrayBuffer(1) } };
 await assert.rejects(readFileRegion(invalid, crop), /Short TIFF rows/);
 const rect = { x: 0, y: 0, width: 1, height: 1 };
 assert.equal(await readFileRegion(layout, { ...rect, x: width }), null);
 await assert.rejects(readFileRegion(layout, rect, AbortSignal.abort()), { name: 'AbortError' });
 const short = { ...layout, source: { ...file, read: async () => bytes.subarray(0, 3), stream: () => file.stream(0, 11) } };
 await assert.rejects(readFileRegion(short, rect), /Short TIFF region/);
 await assert.rejects(readFileRegion(short, { ...rect, height: 200 }), /Short TIFF region/);
 await assert.rejects(tryFilePreview({ ...file, stream: short.source.stream }, wasm), /Short raw raster/);
 // A failed range must release its three peers, even with no bytes pending.
 let cancelled = 0;
 await assert.rejects(tryFilePreview({ ...file, stream(start) {
  if (start === offset) return file.stream(start, 11);
  return new ReadableStream({ cancel() { cancelled++; } });
 } }, wasm), /Short raw raster/);
 assert.equal(cancelled, 3);
 // Move just the IFD after the pixels without allocating another half GiB.
 const tail = prefix.slice(8, 134);
 view.setUint32(4, bytes.length, true);
 const trailing = await tryFilePreview({
  ...file, size: bytes.length + tail.length,
  async read(start, length) { return start === bytes.length ? tail : file.read(start, length); },
 }, wasm);
 assert.ok(Buffer.from(trailing.preview.data.buffer).equals(Buffer.from(preview.data.buffer)));
 assert.equal(trailing.preview.min, -500);
 assert.equal(trailing.preview.max, 670);
}

// A zero-length strip is not the start of the TIFF header. Include both
// a missing interior strip and a missing short final strip.
async function sparseStrips(wasm) {
 const { wideTiff } = require('./lib/wide-tiff.js');
 const { tryParallelTiffDetail, tryParallelTiffPreview } = await import('../out/media/modules/strip-parallel-decode.js');
 for (const compression of [1, 8]) {
  const le = compression === 1;
  let strip = 0;
  const { bytes, width, height, sample } = wideTiff(16, true, le, 32769, 97, {
   compression,
   encode(data) {
    if (strip++ % 2) return new Uint8Array();
    return compression === 1 ? data : require('node:zlib').deflateSync(data);
   },
  });
  const expected = (x, y) => Math.floor(y / 31) % 2 ? 0 : sample(x, y);
  const full = wasm.decode_tiff(bytes);
  const values = full.take_data_as_f32();
  full.free();
  assert.equal(values.length, width * height);
  assert.ok(values.every((v, i) => v === expected(i % width, Math.floor(i / width))));
  const source = Uint8Array.from(bytes).buffer;
  const preview = await tryParallelTiffPreview(source, wasm);
  assert.ok(preview?.data instanceof Uint16Array);
  assert.equal(preview.min, 0);
  assert.equal(preview.max, 65535);
  const step = wasm.tiff_preview_reduction(bytes);
  assert.ok(preview.data.every((v, i) => v === expected(i % preview.width * step, Math.floor(i / preview.width) * step)));
  const serial = wasm.decode_tiff_preview(bytes);
  assert.deepEqual(serial.take_data_as_u8(), new Uint8Array(preview.data.buffer));
  serial.free();
  for (const y of [30, 42, 61, 92, 95]) {
   const region = await tryParallelTiffDetail(source, wasm, { x: 7, y, width: 3, height: 2 });
   assert.deepEqual(region?.data, Float32Array.from({ length: 6 }, (_, i) => expected(7 + i % 3, y + Math.floor(i / 3))));
  }
 }
}

async function integerPreviews(wasm) {
 const { wideTiff } = require('./lib/wide-tiff.js');
 const { tryParallelTiffDetail, tryParallelTiffPreview, packTiffRange } = await import('../out/media/modules/strip-parallel-decode.js');
 const sparse = packTiffRange(Uint8Array.of(255, 216, 12, 13), Float64Array.of(0, 0), Float64Array.of(0, 4),
  0, 2, Uint8Array.of(255, 216, 23, 255, 217));
 assert.deepEqual(sparse.rangeCounts, Uint32Array.of(0, 5));
 assert.deepEqual(sparse.blob, Uint8Array.of(255, 216, 23, 12, 13));
 // libtiff tiffcp -L -r 8 -c jpeg:95, flat rows 37, 128 and 250.
 // These strips exceed the JPEG library's default 16384-pixel width.
 const jpeg = Uint8Array.from(fs.readFileSync('test-samples/large/wide-jpeg.tif'));
 const full = wasm.decode_tiff(jpeg);
 const pixels = full.take_data_as_u8();
 full.free();
 assert.equal(pixels.length, 32769 * 17);
 assert.ok(pixels.every((v, i) => v === (i < 32769 * 8 ? 37 : i < 32769 * 16 ? 128 : 250)));
 const wide = await tryParallelTiffPreview(jpeg.buffer, wasm);
 assert.equal(wide.min, 37);
 assert.equal(wide.max, 250);
 assert.equal(wide.data[0], 37);
 assert.equal(wide.data[wide.width], 250);
 const detail = await tryParallelTiffDetail(jpeg.buffer, wasm, { x: 32768, y: 7, width: 1, height: 10 });
 assert.deepEqual(detail.data, Float32Array.of(37, 128, 128, 128, 128, 128, 128, 128, 128, 250));
 const serial = wasm.decode_tiff_preview(jpeg);
 assert.deepEqual(serial.take_data_as_u8(), wide.data);
 serial.free();
 for (const bits of [8, 16]) {
  const Carrier = bits === 8 ? Uint8Array : Uint16Array;
  assert.equal(wasm.tiff_preview_reduction(wideTiff(bits, false, true, 32767, 1).bytes), 0);
  for (const [compressed, le] of [[false, true], [true, true], [true, false]]) {
   const { bytes, width, height, max, sample } = wideTiff(bits, compressed, le);
   const source = Uint8Array.from(bytes).buffer;
   const reduction = wasm.tiff_preview_reduction(bytes);
   assert.equal(reduction, 16);
   const preview = await tryParallelTiffPreview(source, wasm);
   assert.ok(preview?.data instanceof Carrier, 'native unsigned preview');
   assert.equal(preview.bitsPerSample, bits);
   assert.equal(preview.sampleFormat, 1);
   assert.equal(preview.min, 0);
   assert.equal(preview.max, max);
   const whole = wasm.decode_tiff_preview(bytes);
   assert.equal(whole.sample_kind, preview.sampleKind);
   assert.equal(whole.page_directory_json, preview.pageDirectoryJson);
   assert.equal(whole.all_tags_json, preview.allTagsJson);
   assert.deepEqual(whole.take_data_as_u8(), new Uint8Array(preview.data.buffer));
   whole.free();
   let index = 0;
   for (let y = 0; y < height; y += reduction) for (let x = 0; x < width; x += reduction) {
    assert.equal(preview.data[index++], sample(x, y));
   }
   assert.equal(index, preview.data.length);
   for (const [x, y] of [[7, 1], [9, 2], [width - 3, height - 2], [513, 30]]) {
    const region = await tryParallelTiffDetail(source, wasm, { x, y, width: 3, height: 2 });
    assert.ok(region?.data instanceof Float32Array);
    assert.equal(region.bitsPerSample, bits);
    assert.deepEqual(region.data, Float32Array.from({ length: 6 }, (_, i) => sample(x + i % 3, y + Math.floor(i / 3))));
   }
  }
 }
}

// Every other gray sample type previews as floats, with the range of the whole
// image, and a region keeps the stored values that a float32 would round.
async function wideSamplePreviews(wasm) {
 const { wideTiff } = require('./lib/wide-tiff.js');
 const { takeTiffRegion } = await import('../out/media/modules/wasm-decoders.js');
 const { tryParallelTiffPreview } = await import('../out/media/modules/strip-parallel-decode.js');
 const kinds = [
  [2, 8, 'setInt8', -128, 127], [2, 16, 'setInt16', -32768, 32767],
  [2, 32, 'setInt32', -2147483647, 2147483647], [1, 32, 'setUint32', 0, 4294967295],
  [3, 64, 'setFloat64', -1234567.891, 98765.4321],
 ];
 for (const [format, bits, setter, low, high] of kinds) {
  const sample = (x, y) => x === 7 && y === 1 ? high : x === 9 && y === 2 ? low : (x * 17 + y * 79) % 101 + (format === 1 ? 0 : -50);
  const encoder = { format, sample, write: (view, at, value, le) => view[setter](at, value, le) };
  for (const [compressed, le] of [[false, true], [true, false]]) {
   const name = `format ${format}, ${bits} bits, ${compressed ? 'compressed big' : 'raw little'} endian`;
   const { bytes } = wideTiff(bits, compressed, le, 32769, 97, encoder);
   const reduction = wasm.tiff_preview_reduction(bytes);
   assert.equal(reduction, 16, name);
   const preview = await tryParallelTiffPreview(Uint8Array.from(bytes).buffer, wasm);
   assert.ok(preview?.data instanceof Float32Array, name);
   assert.deepEqual([preview.sampleFormat, preview.bitsPerSample], [format, bits]);
   assert.deepEqual([preview.min, preview.max], [Math.fround(low), Math.fround(high)], name);
   assert.equal(preview.data.length, preview.width * preview.height);
   assert.ok(preview.data.every((v, i) => v === sample(i % preview.width * 16, Math.floor(i / preview.width) * 16)), name);
   const serial = wasm.decode_tiff_preview(bytes);
   assert.deepEqual(serial.take_data_as_f32(), preview.data, name);
   serial.free();
   const region = takeTiffRegion(wasm.decode_tiff_region(bytes, 0, 6, 1, 4, 2));
   assert.equal((region.exactData ?? region.data)[1], high, name);
   assert.equal((region.exactData ?? region.data)[7], low, name);
   assert.equal(!!region.exactData, bits >= 32, name);
   assert.equal(region.data[1], Math.fround(high));
  }
 }
}

// WhiteIsZero keeps its stored values and only says so; palette indices show
// their colours, never a mix of neighbouring classes.
async function classAndInvertedPreviews(wasm) {
 const { wideTiff } = require('./lib/wide-tiff.js');
 const { takeTiffRegion } = await import('../out/media/modules/wasm-decoders.js');
 const { tryParallelTiffPreview, tryParallelTiffDetail } = await import('../out/media/modules/strip-parallel-decode.js');
 for (const [compressed, le] of [[false, true], [true, false]]) {
  for (const bits of [8, 16]) {
   const { bytes, sample, max } = wideTiff(bits, compressed, le, 32769, 97, { photometric: 0 });
   const source = Uint8Array.from(bytes).buffer;
   const preview = await tryParallelTiffPreview(source, wasm);
   assert.equal(preview.photometricInterpretation, 0);
   assert.deepEqual([preview.min, preview.max], [0, max]);
   assert.ok(preview.data.every((v, i) => v === sample(i % preview.width * 16, Math.floor(i / preview.width) * 16)));
   const detail = await tryParallelTiffDetail(source, wasm, { x: 7, y: 1, width: 3, height: 1 });
   assert.deepEqual(detail.data, Float32Array.from([0, 1, 2], i => sample(7 + i, 1)));
   const whole = wasm.decode_tiff(bytes);
   assert.equal(whole.photometric_interpretation, 0);
   whole.free();
  }
  for (const bits of [8, 16]) {
   const color = index => [index * 3 % 256, 255 - index, index * 7 % 256];
   const palette = [0, 1, 2].flatMap(plane => Array.from({ length: 2 ** bits }, (_, i) => color(i % 256)[plane] * 257));
   const { bytes, sample } = wideTiff(bits, compressed, le, 32769, 97, { photometric: 3, palette });
   assert.equal(wasm.tiff_preview_reduction(bytes), 16);
   assert.equal(await tryParallelTiffPreview(Uint8Array.from(bytes).buffer, wasm), null, 'indices are looked up in one worker');
   const preview = wasm.decode_tiff_preview(bytes);
   assert.deepEqual([preview.channels, preview.bits_per_sample, preview.photometric_interpretation], [3, 8, 2]);
   const width = preview.width;
   const pixels = preview.take_data_as_u8();
   assert.equal(pixels.length, width * preview.height * 3);
   assert.ok(pixels.every((v, i) => {
    const pixel = Math.floor(i / 3);
    return v === color(sample(pixel % width * 16, Math.floor(pixel / width) * 16) % 256)[i % 3];
   }), `${bits}-bit palette`);
   preview.free();
   const region = takeTiffRegion(wasm.decode_tiff_region(bytes, 0, 32767, 95, 9, 9));
   assert.deepEqual([region.width, region.height, region.channels, region.bitsPerSample], [2, 2, 3, 8]);
   assert.deepEqual([...region.data], [[32767, 95], [32768, 95], [32767, 96], [32768, 96]].flatMap(([x, y]) => color(sample(x, y) % 256)));
  }
 }
}

// Uncompressed tiles stored in order: one band per tile row, padding cropped,
// extrema off the preview grid, and detail reads across tile boundaries.
async function tiledRawPreview(wasm) {
 const { tryFilePreview, readFileRegion } = await import('../out/media/modules/file-tiff-preview.js');
 const { tryParallelTiffDetail, tryParallelTiffPreview } = await import('../out/media/modules/strip-parallel-decode.js');
 const { takeTiffRegion } = await import('../out/media/modules/wasm-decoders.js');
 for (const [bits, format] of [[8, 1], [16, 1], [32, 3], [32, 1], [32, 2]]) {
  const float = format === 3, integer32 = bits === 32 && !float;
  const width = 32800, height = integer32 ? 35 : 300, tw = 256, tl = integer32 ? 16 : 128, size = bits / 8;
  const across = Math.ceil(width / tw), down = Math.ceil(height / tl), n = across * down;
  const max = float ? 1000.5 : format === 2 ? 2147483647 : 2 ** bits - 1;
  const min = format === 2 ? -2147483647 : 0;
  const sample = (x, y) => x === 33 && y === 5 ? max : x === 1 && y === height - 1 ? min
   : float && x === 40 && y === 7 ? NaN : (x * 7 + y * 31) % (float ? 997 : max - 3) + (format === 2 ? -5000 : 2);
  const tileBytes = tw * tl * size;
  const header = 512 + 8 * n;
  const bytes = new Uint8Array(header + n * tileBytes);
  const view = new DataView(bytes.buffer);
  const tags = [
   [256, 4, width], [257, 4, height], [258, 3, bits], [259, 3, 1], [262, 3, 1], [277, 3, 1],
   [322, 3, tw], [323, 3, tl], [324, 4, 512, n], [325, 4, 512 + 4 * n, n], [339, 3, format],
  ];
  bytes.set([73, 73, 42, 0, 8, 0, 0, 0, tags.length, 0]);
  tags.forEach(([tag, type, value, count = 1], i) => {
   const pos = 10 + i * 12;
   view.setUint16(pos, tag, true); view.setUint16(pos + 2, type, true);
   view.setUint32(pos + 4, count, true);
   (type === 3 ? view.setUint16 : view.setUint32).call(view, pos + 8, value, true);
  });
  for (let t = 0; t < n; t++) {
   const base = header + t * tileBytes;
   view.setUint32(512 + 4 * t, base, true); view.setUint32(512 + 4 * (n + t), tileBytes, true);
   const tx = t % across, ty = Math.floor(t / across);
   for (let r = 0; r < tl; r++) for (let c = 0; c < tw; c++) {
    const x = tx * tw + c, y = ty * tl + r;
    // Padding holds values outside the true range.
    const v = x < width && y < height ? sample(x, y) : float ? ((x + y) % 2 ? 1e30 : -1e30) : (x + y) % 2 ? max : 0;
    if (float) view.setFloat32(base + (r * tw + c) * 4, v, true);
    else if (integer32) view[format === 2 ? 'setInt32' : 'setUint32'](base + (r * tw + c) * 4, v, true);
    else if (bits === 8) bytes[base + r * tw + c] = v;
    else view.setUint16(base + (r * tw + c) * 2, v, true);
   }
  }
  const reduction = wasm.tiff_preview_reduction(bytes);
  assert.ok(reduction > 1);
  if (integer32) {
   // A raw integer tile has the same byte count as float32. Convert its
   // samples for the preview and retain every stored bit for inspection.
   const preview = await tryParallelTiffPreview(bytes.slice().buffer, wasm);
   assert.ok(preview?.data instanceof Float32Array);
   assert.deepEqual([preview.sampleFormat, preview.bitsPerSample], [format, bits]);
   assert.deepEqual([preview.min, preview.max], [Math.fround(min), Math.fround(max)]);
   const w = Math.ceil(width / reduction), h = Math.ceil(height / reduction);
   assert.deepEqual([preview.width, preview.height], [w, h]);
   assert.deepEqual(preview.data, Float32Array.from({ length: w * h }, (_, i) =>
    sample(i % w * reduction, Math.floor(i / w) * reduction)));
   const serial = wasm.decode_tiff_preview(bytes);
   assert.deepEqual(serial.take_data_as_f32(), preview.data);
   serial.free();
   const region = takeTiffRegion(wasm.decode_tiff_region(bytes, 0, 33, 5, 1, 1));
   assert.equal(region.exactData[0], max);
   continue;
  }
  const file = {
   parallelReads: 4, size: bytes.length,
   async read(start, length, signal) { signal?.throwIfAborted(); return bytes.subarray(start, start + length); },
   stream(start, length) {
    const end = start + length;
    return new ReadableStream({ pull(controller) {
     if (start >= end) { controller.close(); return; }
     const next = Math.min(end, start + 70001);
     controller.enqueue(bytes.subarray(start, next));
     start = next;
    } });
   },
  };
  const result = await tryFilePreview(file, wasm);
  assert.equal(result?.preview.decodedWith, 'wasm (file-backed tile preview)');
  const reference = wasm.decode_tiff_preview(bytes);
  assert.equal(result.preview.min, reference.min_value);
  assert.equal(result.preview.max, reference.max_value);
  assert.equal(result.preview.min, 0);
  assert.equal(result.preview.max, max);
  const expected = float ? reference.take_data_as_f32() : bits === 8 ? reference.take_data_as_u8() : new Uint16Array(reference.take_data_as_u8().buffer);
  reference.free();
  assert.deepEqual(new Uint8Array(result.preview.data.buffer), new Uint8Array(expected.buffer, expected.byteOffset, expected.byteLength));
  const { layout } = result;
  for (const [x, y, w, h] of [[250, 120, 20, 30], [0, 0, 1, 1], [width - 40, height - 50, 40, 50], [100, 2, 700, 290]]) {
   const part = await readFileRegion(layout, { x, y, width: w, height: h });
   assert.equal(part.data.length, w * h);
   for (let i = 0; i < w * h; i++) {
    assert.ok(Object.is(part.data[i], sample(x + i % w, y + Math.floor(i / w))), `${bits}-bit tile detail ${x},${y}`);
   }
   const pooled = await tryParallelTiffDetail(bytes.slice().buffer, wasm, { x, y, width: Math.min(w, tw - x % tw), height: Math.min(h, tl - y % tl) });
   if (pooled) assert.ok(Object.is(pooled.data[0], part.data[0]));
  }
  assert.equal(await readFileRegion(layout, { x: width - 1, y: 0, width: 2, height: 1 }), null);
  await assert.rejects(readFileRegion({ ...layout, source: { ...file, read: async () => bytes.subarray(0, 3) } },
   { x: 0, y: 0, width: 2, height: 2 }), /Short TIFF tile/);
  // A sparse tile keeps the ordinary decoder.
  view.setUint32(512 + 4 * (n + 3), 0, true);
  assert.equal(await tryFilePreview(file, wasm), null);
 }
}

async function main() {
 global.Worker = BrowserWorker;
 global.fetch = async url => String(url).endsWith('stripDecodeWorker.bundle.js')
  ? new Response(fs.readFileSync('media/stripDecodeWorker.bundle.js')) : nativeFetch(url);
 const module = await WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm'));
 global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: Promise.resolve(module) };
 const wasm = await import('../media/wasm/tiff-wasm.js');
 const { memory } = await wasm.default({ module_or_path: module });
 const { tryParallelTiffPreview } = await import('../out/media/modules/strip-parallel-decode.js');

 await sparseStrips(wasm);
 await integerPreviews(wasm);
 await rawPreview(wasm, memory);
 await tiledRawPreview(wasm);
 await wideSamplePreviews(wasm);
 await classAndInvertedPreviews(wasm);
 const file = 'test-samples/large/preview_pool_f32.tif';
 const bytes = new Uint8Array(fs.readFileSync(file));
 assert.ok(wasm.tiff_preview_reduction(bytes) > 0, `${file}: no bounded preview route`);
 const preview = await tryParallelTiffPreview(bytes.slice().buffer, wasm);
 assert.ok(preview, `${file}: pool declined the preview`);

 const reference = wasm.decode_tiff_preview(bytes);
 const expected = reference.take_data_as_f32();
 assert.equal(preview.width, reference.width, 'width');
 assert.equal(preview.height, reference.height, 'height');
 assert.ok(Object.is(preview.min, reference.min_value), `min ${preview.min} != ${reference.min_value}`);
 assert.ok(Object.is(preview.max, reference.max_value), `max ${preview.max} != ${reference.max_value}`);
 assert.equal(preview.pageDirectoryJson, reference.page_directory_json, 'overview directory');
 assert.equal(preview.allTagsJson, reference.all_tags_json, 'tags');
 assert.equal(preview.pageIndex, 1, 'opens on the generated overview page');
 assert.equal(preview.pageCount, 2, 'source page plus generated overview');
 reference.free();
 assert.ok(Buffer.from(preview.data.buffer, preview.data.byteOffset, preview.data.byteLength)
  .equals(Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength)), `${file}: preview pixels differ`);

 // A TIFF small enough to display whole has no preview route.
 const small = fs.readFileSync('test-samples/strip_pool_rgbf32.tif');
 assert.equal(await tryParallelTiffPreview(small.buffer.slice(small.byteOffset, small.byteOffset + small.byteLength), wasm), null, 'small TIFF');
 console.log(`TIFF preview pool: ${preview.width}x${preview.height} preview identical, range ${preview.min}..${preview.max}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
 global.fetch = nativeFetch;
 await Promise.all(workers.map(worker => worker.terminate()));
});
