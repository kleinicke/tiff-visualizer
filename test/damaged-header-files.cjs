'use strict';
// Files whose headers declare enormous or empty rasters over a few bytes of
// data. Every host must fail them quickly with a message, without reserving
// the declared size (a 60000 x 60000 TIFF once left 3.7 GB allocated by the
// geotiff.js fallback). Shared by test/web/damaged-headers.spec.ts and the
// JetBrains and Python truncated-file runs.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

/** A little-endian baseline TIFF with one strip holding `data`. */
function tiff(width, height, options = {}) {
	const data = options.data ?? Buffer.alloc(64);
	const entries = [
		[256, 4, width], [257, 4, height], [258, 3, 16], [259, 3, options.compression ?? 1], [262, 3, 1],
		[273, 4, 0], [277, 3, 1], [278, 4, options.rows ?? height], [279, 4, data.length],
	];
	const dataOffset = 8 + 2 + entries.length * 12 + 4;
	const ifd = Buffer.alloc(2 + entries.length * 12 + 4);
	ifd.writeUInt16LE(entries.length, 0);
	entries.forEach(([tag, type, value], i) => {
		const at = 2 + i * 12;
		ifd.writeUInt16LE(tag, at);
		ifd.writeUInt16LE(type, at + 2);
		ifd.writeUInt32LE(1, at + 4);
		if (type === 3) ifd.writeUInt16LE(tag === 273 ? dataOffset : value, at + 8);
		else ifd.writeUInt32LE(tag === 273 ? dataOffset : value, at + 8);
	});
	return Buffer.concat([Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]), ifd, data]);
}

function pngChunk(type, data) {
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(zlib.crc32(body) >>> 0);
	return Buffer.concat([length, body, crc]);
}

/** File name (its extension routes it) to bytes. */
function damagedHeaderFiles() {
	return {
		'huge-raw.tif': tiff(60000, 60000),
		'huge-deflate.tif': tiff(60000, 60000, { compression: 8, data: zlib.deflateSync(Buffer.alloc(1 << 20)) }),
		'zero-width.tif': tiff(0, 10),
		'zero-rows-per-strip.tif': tiff(10, 10, { rows: 0 }),
		'huge.png': Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			pngChunk('IHDR', Buffer.from([0, 0, 0xc3, 0x50, 0, 0, 0xc3, 0x50, 16, 6, 0, 0, 0])),
			pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(8 << 20), { level: 9 })),
			pngChunk('IEND', Buffer.alloc(0)),
		]),
		'huge.pfm': Buffer.concat([Buffer.from('Pf\n100000 100000\n-1.0\n'), Buffer.alloc(64)]),
		'huge.pgm': Buffer.concat([Buffer.from('P5\n70000 70000\n65535\n'), Buffer.alloc(64)]),
		'huge.hdr': Buffer.concat([Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 90000 +X 90000\n'), Buffer.alloc(64)]),
		// A 30 KB ZIP EXR widened to 100000 x 1250 float pixels: more than
		// deflate could expand it to, though within the generic allowance.
		'huge-window.exr': (() => {
			const bytes = Buffer.from(fs.readFileSync(path.join(__dirname, '..', 'test-samples', 'exr_zip_pool_f32.exr')));
			const key = Buffer.from('dataWindow\0box2i\0\x10\0\0\0', 'latin1');
			bytes.writeInt32LE(99999, bytes.indexOf(key) + key.length + 8);
			return bytes;
		})(),
		'huge.npy': (() => {
			const header = "{'descr': '<f8', 'fortran_order': False, 'shape': (200000, 200000), }".padEnd(117) + '\n';
			const length = Buffer.alloc(2);
			length.writeUInt16LE(header.length);
			return Buffer.concat([Buffer.from([0x93]), Buffer.from('NUMPY\x01\x00', 'latin1'), length, Buffer.from(header), Buffer.alloc(64)]);
		})(),
	};
}

module.exports = { damagedHeaderFiles };
