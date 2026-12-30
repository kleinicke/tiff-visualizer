// Zarr folders through the decoder itself: the samples of the fixtures, and
// damaged versions of every one of their files, which must be refused or shown
// in part, never crash the module. scripts/differential/make_zarr.py compares
// many more variants with zarr-python.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wasm = await import("../media/wasm/codec-wasm.js");
await wasm.default({ module_or_path: fs.readFileSync(path.join(root, "media/wasm/codec-wasm.wasm")) });
const { readZarrDocuments, findZarrFolders } = await import("../out/media/modules/zarr-folder.js");

/** A folder in memory: its files by path. */
function load(name) {
  const base = path.join(root, "test-samples/zarr", name);
  return new Map(fs.readdirSync(base, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .map((file) => [path.relative(base, file).split(path.sep).join("/"), fs.readFileSync(file)]));
}
const listed = [];
const folderOf = (files) => ({
  text: async (name) => files.get(name)?.toString("utf8") ?? null,
  list: async (at) => {
    listed.push(at);
    const inside = [...files.keys()].filter((key) => !at || key.startsWith(`${at}/`)).map((key) => key.slice(at ? at.length + 1 : 0).split("/"));
    return [...new Map(inside.map((parts) => [parts[0], parts.length > 1]))].map(([name, directory]) => ({ name, directory }));
  },
});

function region(dataset, files, request) {
  const parts = [], pieces = [];
  for (let trip = 0; trip < 4; trip++) {
    let result;
    try {
      result = dataset.region(JSON.stringify(request), JSON.stringify(parts), Buffer.concat(pieces));
    } catch (error) {
      const [, needed] = String(error?.message ?? error).split("[need-chunks]");
      if (!needed) { throw error; }
      for (const part of JSON.parse(needed)) {
        const file = files.get(part.key);
        if (!file) { parts.push(part); continue; }
        const start = part.end ? Math.max(0, file.length - part.length) : part.offset ?? 0;
        const piece = part.length ? file.subarray(start, start + part.length) : file;
        parts.push({ ...part, size: piece.length });
        pieces.push(piece);
      }
      continue;
    }
    try {
      const data = result.sample_kind === 1 ? result.take_data_as_u8() : result.sample_kind === 2 ? result.take_data_as_u16() : result.take_data_as_f32();
      return { width: result.width, height: result.height, data, metadata: JSON.parse(result.metadata_json) };
    } finally { result.free(); }
  }
  throw new Error("asks for the same chunks again");
}

const cells = load("cells.ome.zarr"), results = load("results.zarr");
{
  const dataset = new wasm.ZarrDataset(JSON.stringify(await readZarrDocuments(folderOf(cells))));
  const { levels, metadata } = JSON.parse(dataset.describe("{}"));
  assert.deepEqual(levels.map(({ width, height, factor }) => [width, height, factor]), [[60, 40, 1], [30, 20, 2]]);
  assert.deepEqual([metadata.scalingXUm, metadata.scalingYUm, metadata.scalingZUm], [0.25, 0.25, 2]);
  assert.deepEqual(metadata.channelNames, ["DAPI", "GFP"]);
  assert.deepEqual(metadata.channelColors, ["#0000ff", "#00ff00"]);
  const sample = (x, y) => 12000 + 60 * y + x;
  const indices = { C: 1, Z: 2 };
  const whole = region(dataset, cells, { indices });
  assert.ok(whole.data.every((value, i) => value === sample(i % 60, Math.floor(i / 60))));
  const part = region(dataset, cells, { indices, x: 13, y: 8, width: 20, height: 5 });
  assert.deepEqual([part.width, part.height], [20, 5]);
  assert.ok(part.data.every((value, i) => value === sample(13 + (i % 20), 8 + Math.floor(i / 20))));
  const reduced = region(dataset, cells, { indices, level: 1, step: 2, x: 2, y: 1, width: 5, height: 4 });
  assert.ok(reduced.data.every((value, i) => value === sample(4 * (2 + (i % 5)), 4 * (1 + Math.floor(i / 5)))));
  dataset.free();
}
{
  listed.length = 0;
  const documents = await readZarrDocuments(folderOf(results));
  assert.deepEqual(listed.sort(), ["", "run1"], "a folder of chunks is never listed");
  assert.deepEqual(await findZarrFolders(folderOf(results)), [""]);
  assert.deepEqual(await findZarrFolders(folderOf(new Map([...results].map(([key, file]) => [`b/${key}`, file])))), ["b"]);
  const dataset = new wasm.ZarrDataset(JSON.stringify(documents));
  const plane = region(dataset, results, { indices: { "Axis 0": 3 } });
  assert.equal(plane.metadata.array, "run1/depth");
  assert.ok(plane.data.every((value, i) => value === 300 + Math.floor(i / 32) + (i % 32) / 32));
  dataset.free();
  // One damaged chunk leaves the others visible, and is reported.
  const damaged = new Map(results).set("run1/depth/0.0.0", Buffer.from("damaged"));
  const rest = new wasm.ZarrDataset(JSON.stringify(documents));
  const shown = region(rest, damaged, { indices: {} });
  assert.match(shown.metadata.decodeWarning, /^1 of 9 chunks/);
  assert.deepEqual([shown.data[0], shown.data[12]], [0, 12 / 32]);
  rest.free();
}

let seed = 7;
const random = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const EXTREMES = ["0", "-1", "4294967295", "9007199254740993", "1e300", "null", "[]", "{}", '"x"', "NaN"];
function* versions(name, file) {
  for (const cut of [0, 1, file.length >> 1, file.length - 1]) { yield file.subarray(0, cut); }
  if (/(?:json|\.z\w+)$/.test(name)) {
    const text = file.toString("utf8");
    for (const match of text.matchAll(/-?\d+(?:\.\d+)?|"[^"]*"(?!:)|true|false|null/g)) {
      const extreme = EXTREMES[random(EXTREMES.length)];
      yield Buffer.from(text.slice(0, match.index) + extreme + text.slice(match.index + match[0].length));
    }
  } else {
    for (let i = 0; i < 40; i++) {
      const copy = Buffer.from(file);
      // The index of the shard is at the end, a Blosc header at the start.
      const at = i < 12 ? i : i < 26 ? copy.length - 1 - random(Math.min(100, copy.length)) : random(copy.length);
      copy[Math.min(at, copy.length - 1)] = [0, 0xff, 0x7f, 0x80, random(256)][random(5)];
      yield copy;
    }
  }
}
let tried = 0, refused = 0;
for (const files of [cells, results]) {
  for (const [name, file] of files) {
    for (const damaged of versions(name, file)) {
      const all = new Map(files).set(name, damaged);
      tried++;
      let dataset;
      try {
        dataset = new wasm.ZarrDataset(JSON.stringify(await readZarrDocuments(folderOf(all))));
        dataset.describe("{}");
        region(dataset, all, { indices: { C: name.includes("c/1") ? 1 : 0 } });
      } catch (error) {
        const text = String(error?.message ?? error);
        assert.doesNotMatch(text, /unreachable|out of bounds|recursive|memory|asks for the same/, `${name}: ${text}`);
        refused++;
      }
      dataset?.free();
    }
  }
}
assert.ok(refused > 20 && refused < tried);
console.log(`✅ Zarr: samples, resolutions and shards; ${tried} damaged folders, ${refused} refused, none crashed`);

// Some editor hosts answer Range with a 206 covering the entire shard.
// Exercise the index at the end and a later chunk at a nonzero offset.
const { ResourceFiles } = await import("../out/media/modules/zarr-files.js");
{
  const original = globalThis.fetch;
  try {
    const file = Uint8Array.from({ length: 64 }, (_, i) => i);
    for (const mode of ["partial", "whole", "whole206", "wrong", "short"]) {
      const reads = [];
      const files = new ResourceFiles("https://example.invalid/map.zarr", async () => ({}));
      globalThis.fetch = async (_, { headers }) => {
        reads.push(headers.Range);
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
        if (mode === "whole") return new Response(file);
        const from = mode === "whole206" ? 0 : mode === "wrong" ? 1 : +start;
        const to = mode === "whole206" ? 63 : mode === "wrong" ? 1 : +end;
        return new Response(file.slice(from, mode === "short" ? to : to + 1), {
          status: 206, headers: { "Content-Range": `bytes ${from}-${to}/64` },
        });
      };
      const index = files.read({ key: "0/c/0", end: true, length: 4 });
      if (mode === "wrong" || mode === "short") {
        await assert.rejects(index, /range/i);
        continue;
      }
      assert.deepEqual([...await index], [60, 61, 62, 63]);
      const chunk = await files.read({ key: "0/c/0", offset: 7, length: 3 });
      assert.deepEqual([...chunk], [7, 8, 9]);
      assert.deepEqual(reads, mode === "partial" ? ["bytes=0-0", "bytes=60-63", "bytes=7-9"] : ["bytes=0-0"]);
    }
  } finally { globalThis.fetch = original; }
}
