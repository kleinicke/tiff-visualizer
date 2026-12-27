// The page's decoder is replaced after a crash, and after a failure that grew
// its memory by much: WebAssembly memory never shrinks.
import assert from "node:assert/strict";
import fs from "node:fs";
import { recoverAfterFailure } from "../out/media/modules/wasm-recovery.js";

const root = new URL("..", import.meta.url);
const read = (file) => new Uint8Array(fs.readFileSync(new URL(file, root)));

for (const name of ["tiff", "codec", "jxl"]) {
  const source = Buffer.from(read(`media/wasm/${name}-wasm.js`)).toString("base64");
  const glue = await import(`data:text/javascript;base64,${source}`);
  glue.initSync({ module: new WebAssembly.Module(read(`media/wasm/${name}-wasm.wasm`)) });
  const memory = () => glue.initSync().memory;
  const bytes = () => memory().buffer.byteLength;
  const fresh = bytes();
  let failure = null;
  const wasm = recoverAfterFailure({
    ...glue,
    // Leaves its image unfinished, like a decoder that fails late.
    fail_after_growing: (megabytes) => {
      memory().grow(megabytes * 16);
      throw failure;
    },
  }, bytes, glue.reset_instance);

  const tiff = read("test-samples/bigtiff_u16.tif");
  const decode = () => {
    const image = wasm.decode_tiff_fast(tiff);
    const { width, height } = image;
    const samples = Array.from(image.take_data_as_f32());
    image.free();
    return { width, height, samples };
  };
  const expected = decode();
  assert.equal(expected.samples.length % (expected.width * expected.height), 0);

  // An ordinary error keeps the instance and what lives in it.
  let first = memory();
  let kept = wasm.decode_tiff_fast(tiff);
  failure = "unsupported";
  assert.throws(() => wasm.fail_after_growing(1), (error) => error === "unsupported");
  assert.equal(memory(), first);
  assert.equal(kept.width, expected.width);

  for (const [error, megabytes] of [[new WebAssembly.RuntimeError("unreachable"), 0], ["too short", 200]]) {
    first = memory();
    failure = error;
    assert.throws(() => wasm.fail_after_growing(megabytes), (thrown) => thrown === error);
    assert.notEqual(memory(), first, `${name}: a fresh instance after ${error}`);
    assert.ok(bytes() <= fresh, `${name}: ${bytes()} bytes, started with ${fresh}`);
    // The very next call has its arguments in the new memory.
    assert.deepEqual(decode(), expected);
    // An object of the old instance says so, and freeing it harms nothing.
    assert.throws(() => kept.width, /stale/);
    const other = wasm.decode_tiff_fast(tiff);
    kept.free();
    assert.deepEqual(Array.from(other.take_data_as_f32()), expected.samples);
    other.free();
    kept = wasm.decode_tiff_fast(tiff);
  }
}

// Failures inside a class count too, and the class still works as one.
let resets = 0;
class Dataset {
  static free() {}
  constructor(value) { this.value = value; }
  get size() { return this.value * 2; }
  decode() { throw new WebAssembly.RuntimeError("out of bounds"); }
  free() { this.value = 0; }
}
const { Dataset: Watched } = recoverAfterFailure({ Dataset }, () => 0, () => { resets += 1; });
const dataset = new Watched(21);
assert.ok(dataset instanceof Watched);
assert.equal(dataset.size, 42);
assert.throws(() => dataset.decode(), /out of bounds/);
assert.equal(resets, 1);
dataset.free();
assert.equal(dataset.size, 0);
console.log("✅ The page's decoders are replaced after a crash or a costly failure, and only then");
