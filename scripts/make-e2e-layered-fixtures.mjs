#!/usr/bin/env node
// Writes the layered-document and NIfTI fixtures used by the format-matrix
// end-to-end test (test/web/format-matrix.spec.ts) into test-samples/e2e/.
// The raster fixtures come from scripts/make-e2e-raster-fixtures.py. Each file
// uses the same asymmetric 64x40 pattern so flips and channel swaps show up.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { zipSync, strToU8 } = require('fflate');
const UPNG = require('upng-js');
const { writePsd } = require('ag-psd');

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test-samples', 'e2e');
const W = 64, H = 40;

function pattern() {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const marker = x < 8 && y < 8;
    data[i] = marker ? 255 : x * 4;
    data[i + 1] = marker ? 255 : y * 6;
    data[i + 2] = marker ? 255 : ((x >> 3) + (y >> 3)) % 2 ? 200 : 40;
    data[i + 3] = 255;
  }
  return data;
}

function png(rgba, width = W, height = H) {
  return new Uint8Array(UPNG.encode([rgba.buffer], width, height, 0));
}

// Splits the pattern into two layers so the composite, not one layer, is tested.
function layers() {
  const full = pattern();
  const bottom = full.slice(), top = new Uint8Array(full.length);
  for (let y = 0; y < H; y++) for (let x = W / 2; x < W; x++) {
    const i = (y * W + x) * 4;
    top.set(full.subarray(i, i + 4), i);
    bottom.set([0, 0, 0, 255], i);
  }
  return { full, bottom, top };
}

function writeNifti() {
  // 64x40 int16 volume with one slice: value = x * 10 - y * 7 (signed).
  const header = Buffer.alloc(352);
  header.writeInt32LE(348, 0);
  header.writeInt16LE(3, 40);
  header.writeInt16LE(W, 42); header.writeInt16LE(H, 44); header.writeInt16LE(1, 46);
  header.writeInt16LE(4, 70); header.writeInt16LE(16, 72);
  for (let i = 0; i < 4; i++) header.writeFloatLE(1, 76 + i * 4);
  header.writeFloatLE(352, 108); header.writeFloatLE(1, 112); header.writeFloatLE(0, 116);
  header.write('n+1\0', 344, 'latin1');
  const voxels = Buffer.alloc(W * H * 2);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) voxels.writeInt16LE(x * 10 - y * 7, (y * W + x) * 2);
  fs.writeFileSync(path.join(out, 'pattern_i16.nii'), Buffer.concat([header, voxels]));
}

function writeLayered() {
  const { full, bottom, top } = layers();
  const merged = png(full);
  fs.writeFileSync(path.join(out, 'pattern.ora'), zipSync({
    mimetype: strToU8('image/openraster'),
    'mergedimage.png': merged,
    'stack.xml': strToU8(`<image w="${W}" h="${H}"><stack><layer name="Right" src="data/top.png"/><layer name="Left" src="data/bottom.png"/></stack></image>`),
    'data/top.png': png(top),
    'data/bottom.png': png(bottom),
  }, { mtime: new Date('2026-01-01T00:00:00Z') }));
  fs.writeFileSync(path.join(out, 'pattern.kra'), zipSync({
    mimetype: strToU8('application/x-krita'),
    'mergedimage.png': merged,
    'maindoc.xml': strToU8(`<DOC><IMAGE width="${W}" height="${H}"><layer name="Pixels"/></IMAGE></DOC>`),
  }, { mtime: new Date('2026-01-01T00:00:00Z') }));
  const imageData = (data) => ({ width: W, height: H, data: new Uint8ClampedArray(data) });
  const psd = writePsd({
    width: W, height: H,
    imageData: imageData(full),
    children: [
      { name: 'Left', imageData: imageData(bottom), left: 0, top: 0 },
      { name: 'Right', imageData: imageData(top), left: 0, top: 0 },
    ],
  }, { generateThumbnail: false });
  fs.writeFileSync(path.join(out, 'pattern.psd'), Buffer.from(psd));
}

fs.mkdirSync(out, { recursive: true });
writeNifti();
writeLayered();
