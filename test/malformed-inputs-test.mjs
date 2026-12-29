// Damaged files must be decode errors, never WebAssembly traps, and what does
// decode must have the samples its size promises.
//
// A trap (a Rust panic, or an allocation the 32-bit memory cannot hold)
// leaves the decoder instance unusable for every later image, and a corrupt
// count that is merely reserved stays reserved, since WebAssembly memory never
// shrinks. Each case changes a small committed fixture the way a damaged
// download or a hostile header would: truncation, flipped bytes, 32-bit words
// overwritten with extreme values, and header numbers replaced. Changes are
// seeded, so a failure names a reproducible input.
//
//   node test/malformed-inputs-test.mjs                       every fixture, 60 changes each
//   node test/malformed-inputs-test.mjs --seconds 600 --seed 7 --only jp2 --save DIR
//
//   node test/malformed-inputs-test.mjs --replay FILE
//   node test/malformed-inputs-test.mjs --modules target/wasm-checked
//
// The second form keeps going with new seeds and writes failing inputs to DIR;
// the third shows what one of those does. The last uses the build that also
// stops at an overflow (npm run build:wasm:checked); it adds to any other form.

import assert from "node:assert";
import { fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The value after `name` on the command line. */
function argument(name) {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
}
const wasmPath = (module, ext) =>
  path.join(path.resolve(root, argument("--modules") ?? "media/wasm"), `${module}-wasm.${ext}`);
const MUTATIONS = 60;
/** Growth from one input beyond what any fixture here needs: a corrupt count reserved. */
const DEFAULT_GROWTH_MB = 256;
/** Far longer than any fixture here takes, damaged or not, also on a busy machine. */
const TIME_LIMIT_MS = 3000;
/** Largest committed file that is changed: small ones reach their headers and tables more often. */
const FIXTURE_BYTES = 40 * 1024;

const seconds = Number(argument("--seconds") ?? 0);
const firstSeed = Number(argument("--seed") ?? 0);
const only = argument("--only") ?? "";
/**
 * A long run meets headers that declare a gigabyte in a codec that can really
 * pack one into a few bytes (LERC, LZMA, Zstandard), so it allows more.
 */
const GROWTH_LIMIT = (seconds ? 1536 : DEFAULT_GROWTH_MB) * 1024 * 1024;
const saveTo = argument("--save");
const replay = argument("--replay");
const [shard, shards] = (argument("--shard") ?? "").split("/").map(Number);

for (const module of ["tiff", "codec", "jxl"]) {
  if (!fs.existsSync(wasmPath(module, "wasm"))) {
    throw new Error(
      `media/wasm/${module}-wasm.wasm not found; build the WebAssembly modules first (package.json, build:wasm*)`,
    );
  }
}
const compiled = new Map();

/**
 * A fresh instance of the core ("tiff"), heavy-codec ("codec") or JPEG XL
 * ("jxl") module: after a trap the old one cannot be trusted. The bindings are
 * evaluated here rather than imported, because an imported module is never
 * released, and neither would be the gigabytes a damaged file can take.
 */
function loadWasm(module = "tiff") {
  if (!compiled.has(module)) {
    const names = [];
    const source = fs.readFileSync(wasmPath(module, "js"), "utf8")
      .replace(/^export \{[^}]*\};$/m, "")
      .replace(/^export (class|function) (\w+)/gm, (_, kind, name) => {
        names.push(name);
        return `${kind} ${name}`;
      })
      .replaceAll("import.meta.url", '"file:///"');
    compiled.set(module, {
      bindings: new Function(`"use strict"; ${source}\nreturn { initSync, ${names.join(", ")} };`),
      wasm: new WebAssembly.Module(fs.readFileSync(wasmPath(module, "wasm"))),
    });
  }
  const { bindings, wasm } = compiled.get(module);
  const exports = bindings();
  const { memory } = exports.initSync({ module: wasm });
  return { ...exports, memorySize: () => memory.buffer.byteLength };
}

/** Thrown for a decoded result that contradicts itself. */
class WrongShape extends Error {}

/** Number of samples a decoded image holds, by whichever way its class hands them out. */
function sampleCount(image) {
  if (typeof image.data_len === "number") {
    return image.data_len;
  }
  for (const take of ["take_data_as_f32", "take_data_as_u16", "take_data_as_u8", "take_rgba", "take_data"]) {
    if (typeof image[take] === "function") {
      return image[take]().length;
    }
  }
  return undefined;
}

/** Check a result's sample count against its size, and let go of it. */
function check(image) {
  if (!image || typeof image.free !== "function") {
    return;
  }
  try {
    const { width, height } = image;
    if (typeof width !== "number" || typeof height !== "number") {
      return;
    }
    if (!(width > 0 && height > 0)) {
      throw new WrongShape(`accepted as ${width} x ${height}`);
    }
    const rgba = "take_rgba" in image || image.constructor.name === "PngRgba8Js";
    const channels = rgba ? 4 : image.channels;
    const samples = sampleCount(image);
    if (samples !== undefined && channels !== undefined && samples !== width * height * channels) {
      throw new WrongShape(`${samples} samples for ${width} x ${height} x ${channels}`);
    }
  } finally {
    image.free();
  }
}
/** Results so far, to tell a decoder that refuses everything from one that works. */
let decoded = 0;
const attempt = (fn) => {
  try {
    const result = fn();
    decoded += result === undefined ? 0 : 1;
    check(result);
  } catch (error) {
    // A TypeError is a mistake in this test, such as a renamed export.
    if (error instanceof WebAssembly.RuntimeError || error instanceof WrongShape || error instanceof TypeError) {
      throw error;
    }
    // Left to the module that has the codec, or known not to be supported.
    decoded += /external-codec:|cannot decode yet/.test(String(error)) ? 1 : 0;
  }
};
/** The same bytes as a file of which only the start was read. */
const start = (d) => {
  const length = Math.min(d.length, 4096);
  return [d.subarray(0, length), new Float64Array([0]), new Uint32Array([length]), d.length];
};
const dataset = (Dataset) => (w, d) => {
  const open = new w[Dataset](d);
  try {
    attempt(() => open.decode("{}"));
    attempt(() => open.decode('{"indices":{"Z":1,"T":1,"Component":1}}'));
  } finally {
    open.free();
  }
};

/** What a file holds besides its picture: its list, then a part of every text, table, column and marks in it. */
const contents = (w, d) => {
  // Only the module with the codecs lists contents.
  if (!w.read_contents_ranged) return;
  const ask = (request) => {
    let answer;
    attempt(() => {
      const read = w.read_contents_ranged(d, Float64Array.of(0), Uint32Array.of(d.length), d.length, JSON.stringify(request));
      try {
        answer = read.json && JSON.parse(read.json);
        return read.take_numbers().length + read.take_bytes().length;
      } finally { read.free(); }
    });
    return answer;
  };
  const entries = ask({ op: "list" })?.entries.slice(0, 60) ?? [];
  const picture = entries.find(({ kind }) => kind === "image")?.id ?? "";
  for (const { id, kind, table } of entries) {
    if (kind === "text") ask({ op: "text", id });
    if (kind === "file") ask({ op: "file", id });
    if (!table) continue;
    const { total = 0, columns = [] } = ask({ op: "table", id, first: 0, count: 50 }) ?? {};
    ask({ op: "table", id, first: Math.max(0, total - 1), count: 2 ** 31 });
    for (let column = 0; column < Math.min(columns.length, 12); column++) {
      ask({ op: "column", id, column, first: 0, count: 1000 });
      ask({ op: "column", id, column, row: 0, first: 0, count: 1 });
    }
    ask({ op: "marks", id, picture, x: 1, y: 2, origin: 1, first: 0, count: 1000 });
    ask({ op: "marks", id, picture, x: 3, y: 4, first: 0, count: 1000 });
  }
};

const tiff = (w, d) => {
  attempt(() => w.decode_tiff_fast(d));
  attempt(() => w.tiff_page_directory(d));
  attempt(() => w.decode_tiff_preview(d));
  attempt(() => w.tiff_strip_metadata(d));
  attempt(() => w.tiff_float_strip_plan(d));
  attempt(() => w.decode_tiff_page_fast(d, 1));
  attempt(() => w.decode_tiff_region(d, 0, 1, 1, 9, 5));
};
const exr = (w, d) => {
  attempt(() => w.decode_exr_fast(d));
  attempt(() => w.exr_zip_f32_plan(d));
};
const netpbm = (w, d) => {
  attempt(() => w.decode_ppm_fast(d));
  attempt(() => w.decode_ppm_display_fast(d));
};
// Streamed PNGs allocate their output in JavaScript. Keep corrupt dimensions
// from reserving a large buffer outside the WASM growth check.
function pngBands(decode, ArrayType, data) {
  let height;
  const rows = decode(data, (w, h, channels) => {
    height = h;
    const count = w * h * channels;
    if (count * ArrayType.BYTES_PER_ELEMENT > 16 * 1024 * 1024) return undefined;
    return new ArrayType(count);
  });
  if (rows === undefined ? height !== undefined : !(rows > 0 && rows <= height)) {
    throw new WrongShape(`streamed ${rows} PNG rows for height ${height}`);
  }
  return rows;
}
const png = (w, d) => {
  attempt(() => pngBands(w.decode_png8_into, Uint8Array, d));
  attempt(() => pngBands(w.decode_png16_into, Uint16Array, d));
  attempt(() => w.decode_png_samples_fast(d));
  attempt(() => w.decode_png16_fast(d));
  attempt(() => w.decode_png_low(d));
  attempt(() => w.decode_png_rgba8(d));
};
const psd = (w, d) => {
  attempt(() => w.decode_psd_composite(d));
  attempt(() => w.psd_composite_plan(d));
};
const lif = (w, d) => {
  attempt(() => w.decode_lif_fast(d, "{}"));
  attempt(() => w.decode_lif_ranged(...start(d), "{}"));
  contents(w, d);
};
const jpeg = (w, d) => {
  attempt(() => w.decode_jpeg_lossless_fast(d));
  attempt(() => w.decode_jpeg_samples(d, 3));
  attempt(() => w.extract_exif_tags(d));
};
const volume = (w, d) => {
  attempt(() => w.decode_volume_ranged(...start(d), "{}"));
  dataset("VolumeDataset")(w, d);
};
/** The layout comes from the user, so a file cannot be damaged; its answers and its length can. */
const raw = (w, d) => {
  const n = (i) => d[i % d.length] ?? 0;
  for (const layout of [{ width: 24, height: 16, type: "u2" }, { width: 5, height: 3, type: "f8", channels: 2, offset: 7 },
    { width: 1 + n(0) * n(1), height: 1 + n(2), type: ["u1", "i4", "f2"][n(3) % 3], channels: 1 + n(4) % 5, offset: n(5) * n(6) },
    { width: 2 ** 32 - 1, height: 2 ** 31, type: "f8", channels: 1024 }]) {
    const options = JSON.stringify({ rawLayout: layout, indices: { Z: n(7), View: n(8) % 3 } });
    attempt(() => w.decode_volume_ranged(...start(d), options));
    attempt(() => {
      const open = new w.VolumeDataset(d, options);
      try { return open.decode(options); } finally { open.free(); }
    });
  }
};
const fits = (w, d) => {
  attempt(() => w.decode_fits_fast(d));
  attempt(() => w.decode_fits_ranged(...start(d), "{}"));
  contents(w, d);
};
const netcdf = (w, d) => {
  attempt(() => w.decode_netcdf_fast(d, "{}"));
  attempt(() => w.decode_netcdf_ranged(...start(d), "{}"));
  contents(w, d);
};
/** What reads each extension. An error of the last call is the file's; the others report theirs. */
const DECODERS = {
  tif: tiff, tiff, exr,
  hdr: (w, d) => {
    attempt(() => w.decode_hdr_fast(d));
    attempt(() => w.hdr_scanline_plan(d));
  },
  pfm: (w, d) => attempt(() => w.decode_pfm_fast(d, false)),
  pbm: netpbm, pgm: netpbm, ppm: netpbm, pam: netpbm,
  npy: (w, d) => {
    attempt(() => w.decode_npy_display_fast(d));
    dataset("NumpyDataset")(w, d);
  },
  npz: dataset("NumpyDataset"),
  pt: dataset("NumpyDataset"), pth: dataset("NumpyDataset"), mat: dataset("NumpyDataset"), safetensors: dataset("NumpyDataset"),
  raw, nii: volume, nrrd: volume, mha: volume, mrc: volume,
  fits, fz: fits,
  gz: (w, d) => attempt(() => w.gunzip(d)),
  nc: netcdf, h5: netcdf,
  dcm: (w, d) => {
    attempt(() => w.decode_dicom_fast(d, 0));
    attempt(() => w.dicom_tags(d));
    attempt(() => w.decode_dicom_ranged(...start(d), "{}"));
    contents(w, d);
  },
  czi: (w, d) => {
    attempt(() => w.decode_czi_fast(d, "{}"));
    contents(w, d);
  },
  nd2: (w, d) => {
    attempt(() => w.decode_nd2_fast(d, "{}"));
    attempt(() => w.decode_nd2_fast(d, '{"storedRegions":true}'));
    attempt(() => w.decode_nd2_ranged(...start(d), "{}"));
    contents(w, d);
  },
  lif, lof: lif,
  sdt: (w, d) => attempt(() => w.decode_sdt_fast(d, "{}")),
  sgi: (w, d) => attempt(() => w.decode_sgi_fast(d)),
  tga: (w, d) => attempt(() => w.decode_tga_rgba(d)),
  bmp: (w, d) => attempt(() => w.decode_bmp_rgba(d)),
  png, jpg: jpeg, jls: jpeg, psd,
  heic: (w, d) => attempt(() => w.heic_plan(d)),
  jxr: (w, d) => attempt(() => w.decode_jpegxr_fast(d)),
  jp2: (w, d) => attempt(() => w.decode_jpeg2000_fast(d)),
  j2k: (w, d) => attempt(() => w.decode_jpeg2000_fast(d)),
  jxl: (w, d) => attempt(() => w.decode_jxl_plane(d, "{}")),
};
/** Read by the page's own parsers or the browser, or no image at all. */
// The page reads Sintel depth in place, covered by fast-raw-decoders-test.mjs.
const NOT_DECODED_HERE = new Set(["dpt", "xlef", "xlcf", "xlif", "webp", "avif", "ico", "ora", "kra", "bin", "txt", "md", "json", ""]);
/** Fixtures of files that are refused on purpose: only a header, no picture in them, or an unsupported version. */
const REFUSED = new Set(["report.dcm", "document.dcm", "table-only.fits", "text-only.h5", "huge_20000.jxl", "huge_60000.jxl", "before-1.6.pt"]);
/** Extensions only the heavy-codec and JPEG XL modules read; TIFF and DICOM files are given to both. */
const MODULES = { jxr: ["codec"], jp2: ["codec"], j2k: ["codec"], jls: ["codec"], jpg: ["codec"], jxl: ["jxl"],
  nc: ["tiff", "codec"], h5: ["codec"], fits: ["tiff", "codec"], czi: ["tiff", "codec"], nd2: ["tiff", "codec"], lif: ["tiff", "codec"], exr: ["tiff", "codec"],
  tif: ["tiff", "codec"], tiff: ["tiff", "codec"], dcm: ["tiff", "codec"] };

const samples = path.join(root, "test-samples");
const FIXTURES = fs.readdirSync(samples, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.join(entry.parentPath, entry.name))
  // Folders of chunks rather than files: zarr-test.mjs damages those.
  .filter((file) => !path.relative(samples, file).startsWith(`zarr${path.sep}`))
  // The external Xenium bundle contains tables, archives and sidecars.
  // Its own tests read them together. Keep the image corpus reproducible
  // whether or not the bundle needed by npm test is installed.
  .filter((file) => !file.startsWith(path.join(samples, "scientific", "xenium") + path.sep))
  .filter((file) => fs.statSync(file).size <= FIXTURE_BYTES)
  .filter((file) => !NOT_DECODED_HERE.has(path.extname(file).slice(1)))
  .sort()
  .flatMap((file) => {
    const extension = path.extname(file).slice(1);
    assert.ok(DECODERS[extension], `no decoder for ${file}: add one, or list it as not decoded here`);
    return (MODULES[extension] ?? ["tiff"]).map((module) => ({ module, file, extension }));
  })
  .filter(({ module, file }) => `${module}:${file}`.includes(only));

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

/** What is wrong with how `wasm` decodes `input`, or "". */
function judge(wasm, extension, input) {
  const before = wasm.memorySize();
  const started = performance.now();
  try {
    DECODERS[extension](wasm, input);
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      return `trap (${error.message}) ${replay ? error.stack : ""}`;
    }
    if (error instanceof WrongShape) {
      return error.message;
    }
    if (error instanceof TypeError) {
      throw error;
    }
  }
  const took = performance.now() - started;
  const grown = wasm.memorySize() - before;
  if (grown > GROWTH_LIMIT) {
    return `memory grew by ${Math.round(grown / 2 ** 20)} MB`;
  }
  return took > TIME_LIMIT_MS ? `took ${Math.round(took)} ms` : "";
}

/** Decode `file` with `MUTATIONS` seeded changes. */
function run({ module, file, extension }, seed, until) {
  const relative = path.relative(samples, file);
  let wasm = loadWasm(module);
  const fresh = wasm.memorySize();
  const bytes = new Uint8Array(fs.readFileSync(file));
  const rnd = random(bytes.length + seed * 7919);
  for (let i = -1; i < MUTATIONS; i++) {
    if (until && Date.now() > until) {
      return;
    }
    const input = i < 0 ? bytes : mutate(bytes, i, rnd);
    const name = `${relative} (${module}) seed ${seed} change ${i}`;
    const save = () => {
      fs.mkdirSync(saveTo, { recursive: true });
      const saved = path.join(saveTo, `${module}-${name.replace(/[^\w.-]+/g, "_")}.${extension}`);
      fs.writeFileSync(saved, input);
      return saved;
    };
    // Written first, so that an input which ends the process is still there.
    const saved = saveTo ? save() : "";
    inputs += 1;
    decoded = 0;
    const problem = judge(wasm, extension, input) || (i < 0 && !decoded && !REFUSED.has(path.basename(file)) ? "the unchanged file does not decode" : "");
    if (problem) {
      problems.push(`${name}: ${problem}`);
    } else if (saved) {
      fs.rmSync(saved);
    }
    // Memory once grown would hide the growth caused by the next input.
    if (problem || wasm.memorySize() - fresh > GROWTH_LIMIT / 4) {
      wasm = loadWasm(module);
      // The old memory can be gigabytes, which nothing else tells the collector.
      globalThis.gc();
    }
  }
}

if (replay) {
  const module = path.basename(replay).split("-")[0];
  const wasm = loadWasm(module);
  console.log(judge(wasm, path.extname(replay).slice(1), new Uint8Array(fs.readFileSync(replay))) || "no problem");
} else if (shards) {
  const mine = FIXTURES.filter((_, index) => index % shards === shard);
  const until = seconds ? Date.now() + seconds * 1000 : 0;
  let seed = firstSeed;
  do {
    for (const fixture of mine) {
      run(fixture, seed, until);
    }
    seed += 1;
  } while (Date.now() < until);
  process.send({ inputs, problems });
  process.disconnect();
} else {
  const count = Math.max(1, Math.min(4, os.availableParallelism()));
  const results = await Promise.all(Array.from({ length: count }, (_, index) => new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(import.meta.url), [...process.argv.slice(2), "--shard", `${index}/${count}`], {
      execArgv: ["--expose-gc", "--no-warnings"],
    });
    let result = null;
    child.on("message", (message) => { result = message; });
    child.on("exit", (code) => (result ? resolve(result) : reject(new Error(`a test process ended with code ${code}`))));
    process.on("exit", () => child.kill());
  })));
  for (const result of results) {
    inputs += result.inputs;
    problems.push(...result.problems);
  }
  await declaredSizes();
  assert.deepStrictEqual(problems, []);
  console.log(
    `✅ Damaged files: ${inputs} inputs from ${FIXTURES.length} fixtures decoded consistently or failed cleanly`,
  );
}

// JPEG XR headers whose declared size the file cannot back: the decoder
// used to allocate the pixel buffer, and then four times as much again for
// float samples, infallibly, so wasm32 trapped on "capacity overflow". The
// first asks for 4.3 GB up front; the second fits its 1.4 GB pixel buffer
// and must fail on the float copy instead. Only traps are judged here: the
// second legitimately grows memory while it decodes.
async function declaredSizes() {
// JPEG 2000 images a damaged byte makes a gigabyte wide, in the codestream and
// in the TIFF tags around it. These are refused before memory is taken, by the
// module without the codec as well.
for (const [relative, at, value, module] of [
  ["jpeg2000/palette.jp2", 176, 0x38, "codec"],
  ["jp2_rgb8.tif", 20, 0xc0, "codec"],
  ["jp2_aperio_rgb8.tif", 20, 0xc0, "codec"],
  ["jp2_aperio_rgb8.tif", 20, 0xc0, "tiff"],
]) {
  const wasm = loadWasm(module);
  const bytes = new Uint8Array(fs.readFileSync(path.join(samples, relative)));
  bytes[at] = value;
  inputs += 1;
  decoded = 0;
  const before = wasm.memorySize();
  const problem = judge(wasm, path.extname(relative).slice(1), bytes);
  const grown = wasm.memorySize() - before;
  if (problem || grown > 64 * 2 ** 20) {
    problems.push(`${relative} (${module}) with a damaged width: ${problem || `memory grew by ${grown >> 20} MB`}`);
  }
}
for (const [relative, at, patch] of [
  ["standalone_f32.jxr", 146, [0x80, 0x80, 0x80, 0x80]],
  ["standalone_rgb8.jxr", 145, [0x60, 0x72, 0x49, 0x3c]],
]) {
  const wasm = loadWasm("codec");
  const bytes = new Uint8Array(
    fs.readFileSync(path.join(root, "test-samples", relative)),
  );
  bytes.set(patch, at);
  inputs += 1;
  try {
    wasm.decode_jpegxr_fast(bytes).free();
    problems.push(`${relative} with a damaged size decoded`);
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      problems.push(`${relative} with a damaged size: trap (${error.message})`);
    }
  }
}
}
