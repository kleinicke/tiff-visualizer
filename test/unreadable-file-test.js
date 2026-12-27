/**
 * Files whose name does not tell what they are: which ones open by content,
 * and what the viewer says about those it cannot open.
 *
 * Run with: node test/unreadable-file-test.js
 */
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

function load(entry) {
	const bundle = buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', write: false });
	const module = { exports: {} };
	new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(module, module.exports, require);
	return module.exports;
}
const { contentFormatMismatch } = load('src/util/contentFormat.ts');
const { describeUnreadableFile } = load('media/modules/unreadable-file.ts');
const bytes = (value, length = value.length) => { const out = new Uint8Array(length); out.set(Buffer.from(value, 'latin1')); return out; };

const PNG = bytes('\x89PNG\r\n\x1a\n');
const NPY = bytes('\x93NUMPY\x01\0');
const TIFF = bytes('II*\0', 200);
const DICM = bytes(`${'\0'.repeat(128)}DICM`);
const DUAL = Uint8Array.from(DICM); DUAL.set(TIFF.subarray(0, 4));
const NIFTI = bytes(`${'\0'.repeat(344)}n+1\0`);
const content = (name, prefix) => contentFormatMismatch(`/data/${name}`, prefix)?.hint ?? null;

assert.equal(content('scan.png', PNG), null);
assert.equal(content('photo.jpg', PNG), null, 'one decoder reads both');
assert.equal(content('scan.tif', PNG), 'png');
assert.equal(content('MR.1.2.840.113619.2.55', DICM), 'dicom');
assert.equal(content('IM000001', DICM), null, 'names without an extension are DICOM already');
assert.equal(content('array', NPY), 'npy');
assert.equal(content('stack.ome', TIFF), 'tiff');
assert.equal(content('slide.dcm', DUAL), null, 'a file that is both opens as DICOM');
assert.equal(content('slide.tif', DUAL), 'dicom', 'whatever its name says');
assert.equal(content('slide.tif', TIFF), null, 'an ordinary TIFF stays a TIFF');
assert.equal(content('brain.nii', NIFTI), null);
assert.equal(content('brain.img', NIFTI), 'nii');
assert.equal(content('brain.npy', NIFTI), 'nii', 'the kinds match, the decoders do not');
assert.equal(content('notes.tif', bytes('hello')), null);

const say = (name, prefix) => describeUnreadableFile(`https://host/${name}?version=1`, prefix);
const LFS = 'version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345678\n';
assert.equal(say('a.npy', bytes(LFS)), 'This is a Git LFS pointer, not the image itself (12.3 MB). Run "git lfs pull" in the repository to download it.');
assert.match(say('a.exr', bytes('\n<!DOCTYPE html><html>')), /web page, not an image/);
assert.equal(say('a.tif', bytes('GIF89a')), 'This file is a GIF, although its name ends in ".tif". This viewer cannot open that.');
assert.match(say('a.fits', bytes('\x1f\x8b\x08')), /compressed with gzip/);
assert.equal(say('a.npz', bytes('PK\x03\x04')), '', 'a damaged archive keeps the decoder\'s message');
assert.equal(say('a.tif', PNG), 'This file contains PNG data, although its name ends in ".tif". Rename it to end in ".png" to open it.');
assert.equal(say('a.tif', TIFF), '');
assert.equal(say('a.tif', new Uint8Array(0)), '');
console.log('✅ content decides where the name is wrong, and unreadable files are named');
