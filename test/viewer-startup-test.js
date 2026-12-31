// Check the production viewer graph and a small executable example of its lazy imports.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { build } = require('esbuild');
const { bundleStartup } = require('../scripts/bundle-startup.cjs');

const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');

function dependencies(graph, key, found = new Set()) {
  if (found.has(key)) return found;
  found.add(key);
  for (const ref of graph[key].imports) {
    if (ref.kind === 'import-statement') dependencies(graph, ref.path, found);
  }
  return found;
}

// Resolve imports from the shipped JS again, independently of the manifest.
async function checkPreloads(dir, entry, map) {
  const { metafile } = await build({
    entryPoints: [path.join(dir, entry)], bundle: true, write: false, metafile: true,
    format: 'esm', splitting: true, outdir: path.join(dir, 'unused'),
  });
  const graph = metafile.inputs;
  const byName = new Map(Object.keys(graph).map(file => [relative(dir, file), file]));
  assert.equal(map[''].length, 1);
  for (const [family, declared] of Object.entries(map)) {
    const root = byName.get(family ? declared[0] : entry);
    assert.ok(root, family);
    const files = dependencies(graph, root);
    if (!family) files.delete(root);
    assert.deepEqual(new Set([...files].map(f => relative(dir, f))), new Set(declared), family);
  }
}

async function example(dir) {
  await fs.writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
  // Both chunks export a counter. The lazy processors must share the correct
  // live binding, even when the counters have identical minified names.
  for (const id of ['left', 'right']) {
    await fs.writeFile(path.join(dir, id + '.js'),
      'export let n = 0; export function add() { ++n; }');
    await fs.writeFile(path.join(dir, 'load-' + id + '.js'),
      "import { add, n } from './" + id + ".js'; add(); export { n };");
  }
  const main = path.join(dir, 'viewer.js');
  const media = path.join(dir, 'media');
  await fs.writeFile(main, [
    "import * as a from './left.js'; import * as b from './right.js';",
    "export const counts = () => [a.n, b.n];",
    "export const left = () => import('./load-left.js');",
    "export const right = () => import('./load-right.js');",
  ].join('\n'));
  const { metafile: { outputs } } = await build({
    entryPoints: [main], outdir: media, chunkNames: 'chunks/[name]-[hash]',
    bundle: true, minify: true, format: 'esm', splitting: true, sourcemap: true, metafile: true,
  });
  const entry = Object.keys(outputs).find(f => f.endsWith('/viewer.js'));
  const list = file => [...dependencies(outputs, file)].map(f => relative(media, f));
  const map = { '': list(entry).slice(1) };
  for (const ref of outputs[entry].imports) {
    if (ref.kind === 'dynamic-import') map[ref.path] = list(ref.path);
  }
  assert.ok(map[''].length >= 2);
  await bundleStartup(outputs, map, media);
  await checkPreloads(media, 'viewer.js', map);
  const viewer = await import(pathToFileURL(path.resolve(entry)).href);
  assert.deepEqual(viewer.counts(), [0, 0]);
  assert.equal((await viewer.right()).n, 1);
  assert.deepEqual(viewer.counts(), [0, 1]);
  await viewer.right();
  await viewer.left();
  assert.deepEqual(viewer.counts(), [1, 1]);
}

async function run() {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-startup-')));
  try {
    await example(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
  const map = require('../media/chunks/preload.json');
  assert.ok(Object.keys(map).length > 1);
  await checkPreloads(path.resolve(__dirname, '../media'), 'imagePreview.bundle.js', map);
  console.log('Viewer startup, lazy import identity and processor preloads passed.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
