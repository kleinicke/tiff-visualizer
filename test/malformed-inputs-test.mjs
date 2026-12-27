// Corrupt and truncated files must be decode errors, never WebAssembly traps.
//
// A trap (a Rust panic, or an allocation the 32-bit memory cannot hold)
// leaves the decoder instance unusable for every later image, and a corrupt
// count that is merely reserved stays reserved, since WebAssembly memory never
// shrinks. Each case mutates a small committed fixture the way a damaged
// download or a hostile header would: truncation, flipped bytes, 32-bit words
// overwritten with extreme values, and header numbers replaced. Mutations are
// seeded, so a failure names a reproducible input.

import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wasmPath = (module, ext) =>
  path.join(root, "media", "wasm", `${module}-wasm.${ext}`);
const MUTATIONS = 60;
/** Growth from one input beyond what any fixture here needs: a corrupt count reserved. */
const GROWTH_LIMIT = 256 * 1024 * 1024;

for (const module of ["tiff", "codec"]) {
  if (!fs.existsSync(wasmPath(module, "wasm"))) {
    throw new Error(
      `media/wasm/${module}-wasm.wasm not found; run \`npm run build:wasm\` and \`npm run build:wasm:codecs\` first`,
    );
  }
}
const wasmBytes = new Map();
let generation = 0;

/**
 * A fresh instance of the core ("tiff") or heavy-codec ("codec") module:
 * after a trap the old one cannot be trusted.
 */
async function loadWasm(module = "tiff") {
  generation += 1;
  if (!wasmBytes.has(module)) {
    wasmBytes.set(module, fs.readFileSync(wasmPath(module, "wasm")));
  }
  const url = `${pathToFileURL(wasmPath(module, "js")).href}?instance=${generation}`;
  const mod = await import(url);
  await mod.default({ module_or_path: wasmBytes.get(module) });
  return mod;
}

const free = (value) => {
  if (value && typeof value.free === "function") {
    value.free();
  }
};
const attempt = (fn) => {
  try {
    free(fn());
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      throw error;
    }
  }
};

const tiff = (w, d) => {
  free(w.decode_tiff_fast(d));
  attempt(() => w.tiff_page_directory(d));
  attempt(() => w.decode_tiff_preview(d));
  attempt(() => w.tiff_strip_metadata(d));
  attempt(() => w.tiff_float_strip_plan(d));
};
const DECODERS = {
  tif: tiff,
  exr: (w, d) => {
    free(w.decode_exr_fast(d));
    attempt(() => w.exr_zip_f32_plan(d));
  },
  hdr: (w, d) => {
    free(w.decode_hdr_fast(d));
    attempt(() => w.hdr_scanline_plan(d));
  },
  pfm: (w, d) => free(w.decode_pfm_fast(d, false)),
  pbm: (w, d) => free(w.decode_ppm_fast(d)),
  pgm: (w, d) => free(w.decode_ppm_fast(d)),
  pam: (w, d) => free(w.decode_ppm_fast(d)),
  npy: (w, d) => free(w.decode_npy_fast(d)),
  fits: (w, d) => free(w.decode_fits_fast(d)),
  fz: (w, d) => free(w.decode_fits_fast(d)),
  nc: (w, d) => free(w.decode_netcdf_fast(d, "{}")),
  dcm: (w, d) => free(w.decode_dicom_fast(d, 0)),
  czi: (w, d) => free(w.decode_czi_fast(d, "{}")),
  nd2: (w, d) => free(w.decode_nd2_fast(d, "{}")),
  lif: (w, d) => free(w.decode_lif_fast(d, "{}")),
  lof: (w, d) => free(w.decode_lif_fast(d, "{}")),
  sdt: (w, d) => free(w.decode_sdt_fast(d, "{}")),
  jxr: (w, d) => free(w.decode_jpegxr_fast(d)),
};

const FIXTURES = [
  "binary-test.pbm",
  "test.pgm",
  "wide-range.pgm",
  "rgba.pam",
  "npy_u8_rgb.npy",
  "npy_u16_gray.npy",
  "pfm_gray.pfm",
  "hdr_pool_rgb.hdr",
  "exr_zip_rgba_half_id.exr",
  // Luminance/chroma blocks are read through the offset table and B44 is
  // unpacked by the viewer's own code.
  "exr_luminance_chroma_zip.exr",
  "exr_luminance_chroma_b44.exr",
  "orientation_tag3.tif",
  "shapes_lzw_tiled.tif",
  "lerc_masked_ref_f32.tif",
  "deflate_pred3_f16.tif",
  "ccitt_g4_orientation4.tif",
  "scientific/synthetic-temperature.nc",
  "scientific/synthetic-gradient.fits",
  "scientific/synthetic-float-dither.fits.fz",
  "scientific/synthetic-hcompress-smooth.fits.fz",
  "scientific/synthetic-mask-plio.fits.fz",
  "scientific/synthetic-float-gzip2.fits.fz",
  "scientific/synthetic-ct.dcm",
  "scientific/synthetic-czi-zstd0.czi",
  "scientific/synthetic-stack.nd2",
  "scientific/synthetic-stack.lif",
  "scientific/synthetic-object.lof",
  "scientific/synthetic-flim.sdt",
  // JPEG XR lives in the heavy-codec module. A corrupt coefficient run once
  // indexed past a table in the vendored decoder and trapped it.
  "codec:jxr_rgb8.tif",
  "codec:standalone_rgb8.jxr",
];

/** Deterministic linear congruential generator, so a failure is reproducible. */
function random(seed) {
  let state = seed;
  return (n) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return n > 0 ? state % n : 0;
  };
}

const EXTREME_WORDS = [0xffffffff, 0x7fffffff, 0x80000000, 0x10000000, 0xffff];
const EXTREME_NUMBERS = [
  "4294967295",
  "2147483648",
  "99999999999",
  "65536",
  "-1",
];

function mutate(source, index, rnd) {
  const data = Uint8Array.from(source);
  switch (index % 5) {
    case 0:
      return data.slice(0, rnd(data.length));
    case 1:
      for (let k = 0; k <= rnd(8); k++) {
        data[rnd(data.length)] = rnd(256);
      }
      return data;
    case 2: {
      // Headers and directories sit near the start of these formats.
      const at = rnd(Math.max(1, Math.min(data.length - 4, 2048)));
      const word = EXTREME_WORDS[rnd(EXTREME_WORDS.length)];
      new DataView(data.buffer).setUint32(at, word, rnd(2) === 0);
      return data;
    }
    case 3: {
      // Text headers (NetPBM, PFM, NPY, HDR) keep their sizes as digits.
      const text = Buffer.from(data.subarray(0, 4096)).toString("latin1");
      const numbers = [...text.matchAll(/\d+/g)];
      if (numbers.length === 0) {
        return data.slice(0, rnd(data.length));
      }
      const hit = numbers[rnd(numbers.length)];
      return Uint8Array.from(
        Buffer.concat([
          Buffer.from(data.subarray(0, hit.index)),
          Buffer.from(EXTREME_NUMBERS[rnd(EXTREME_NUMBERS.length)]),
          Buffer.from(data.subarray(hit.index + hit[0].length)),
        ]),
      );
    }
    default:
      return data.slice(0, rnd(Math.min(data.length, 1024)));
  }
}

const problems = [];
let inputs = 0;
for (const entry of FIXTURES) {
  const [module, relative] = entry.includes(":") ? entry.split(":") : ["tiff", entry];
  let wasm = await loadWasm(module);
  const file = path.join(root, "test-samples", relative);
  assert.ok(fs.existsSync(file), `missing fixture ${relative}`);
  const bytes = new Uint8Array(fs.readFileSync(file));
  const decode = DECODERS[path.extname(file).slice(1)];
  assert.ok(decode, `no decoder for ${relative}`);
  decode(wasm, bytes);
  const rnd = random(bytes.length);
  for (let i = 0; i < MUTATIONS; i++) {
    const input = mutate(bytes, i, rnd);
    const before = process.memoryUsage().external;
    inputs += 1;
    try {
      decode(wasm, input);
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) {
        problems.push(`${relative} mutation ${i}: trap (${error.message})`);
        wasm = await loadWasm(module);
        continue;
      }
    }
    // WebAssembly memory counts as external memory, and only grows.
    const grown = process.memoryUsage().external - before;
    if (grown > GROWTH_LIMIT) {
      problems.push(
        `${relative} mutation ${i}: memory grew by ${grown >> 20} MB`,
      );
      wasm = await loadWasm(module);
    }
  }
}

// JPEG XR headers whose declared size the file cannot back: the decoder
// used to allocate the pixel buffer, and then four times as much again for
// float samples, infallibly, so wasm32 trapped on "capacity overflow". The
// first asks for 4.3 GB up front; the second fits its 1.4 GB pixel buffer
// and must fail on the float copy instead. Only traps are judged here: the
// second legitimately grows memory while it decodes.
for (const [relative, at, patch] of [
  ["standalone_f32.jxr", 146, [0x80, 0x80, 0x80, 0x80]],
  ["standalone_rgb8.jxr", 145, [0x60, 0x72, 0x49, 0x3c]],
]) {
  const wasm = await loadWasm("codec");
  const bytes = new Uint8Array(
    fs.readFileSync(path.join(root, "test-samples", relative)),
  );
  bytes.set(patch, at);
  inputs += 1;
  try {
    free(wasm.decode_jpegxr_fast(bytes));
    problems.push(`${relative} with a damaged size decoded`);
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      problems.push(`${relative} with a damaged size: trap (${error.message})`);
    }
  }
}

assert.deepStrictEqual(problems, []);
console.log(
  `✅ Malformed inputs: ${inputs} mutated files across ${FIXTURES.length} fixtures decoded or failed cleanly`,
);
