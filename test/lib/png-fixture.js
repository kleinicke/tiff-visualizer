'use strict';
const zlib = require('node:zlib');

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});
function crc32(bytes) {
	let c = 0xffffffff;
	for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, 'latin1');
	Buffer.from(data).copy(out, 8);
	out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

/** `sample(x, y, channel)` returns values in `0 .. 2^depth - 1`. */
function encodePng({ width, height, ctype, depth, interlace = false, palette, trns, sample }) {
	const channels = CHANNELS[ctype];
	const rowsOf = (x0, y0, dx, dy) => {
		const rows = [];
		for (let y = y0; y < height; y += dy) {
			const xs = [];
			for (let x = x0; x < width; x += dx) xs.push(x);
			if (!xs.length) continue;
			const bits = xs.length * channels * depth;
			const row = Buffer.alloc(1 + Math.ceil(bits / 8));
			let bit = 0;
			for (const x of xs) {
				for (let c = 0; c < channels; c++) {
					const value = sample(x, y, c);
					if (depth === 16) { row.writeUInt16BE(value, 1 + bit / 8); }
					else if (depth === 8) { row[1 + bit / 8] = value; }
					else { row[1 + (bit >> 3)] |= value << (8 - depth - (bit & 7)); }
					bit += depth;
				}
			}
			rows.push(row);
		}
		return rows;
	};
	const rows = interlace ? ADAM7.flatMap(([x0, y0, dx, dy]) => rowsOf(x0, y0, dx, dy)) : rowsOf(0, 0, 1, 1);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = depth; ihdr[9] = ctype; ihdr[12] = interlace ? 1 : 0;
	return new Uint8Array(Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr),
		...(palette ? [chunk('PLTE', palette)] : []),
		...(trns ? [chunk('tRNS', trns)] : []),
		chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
		chunk('IEND', Buffer.alloc(0)),
	]));
}

/** `png` with `[type, bytes]` chunks inserted after its header. */
function withChunks(png, chunks) {
	return Buffer.concat([png.subarray(0, 33), ...chunks.map(([type, data]) => chunk(type, Buffer.from(data))), png.subarray(33)]);
}

/**
 * An animated PNG of whole or partial frames. Each frame is what `encodePng`
 * takes, plus `x`, `y`, `ms`, and the `dispose` and `blend` numbers of `fcTL`.
 * `plays` is 0 for an animation without end.
 */
function encodeApng(frames, plays = 0) {
	const u32 = value => { const out = Buffer.alloc(4); out.writeUInt32BE(value); return out; };
	const u16 = value => { const out = Buffer.alloc(2); out.writeUInt16BE(value); return out; };
	const [first] = frames;
	const head = Buffer.from(encodePng(first)).subarray(0, 33);
	let sequence = 0;
	const body = frames.flatMap((frame, index) => {
		const png = Buffer.from(encodePng(frame));
		const at = png.indexOf('IDAT') - 4;
		const data = png.subarray(at + 8, at + 8 + png.readUInt32BE(at));
		return [
			chunk('fcTL', Buffer.concat([u32(sequence++), u32(frame.width), u32(frame.height), u32(frame.x ?? 0), u32(frame.y ?? 0),
				u16(frame.ms ?? 60), u16(1000), Buffer.from([frame.dispose ?? 0, frame.blend ?? 0])])),
			index ? chunk('fdAT', Buffer.concat([u32(sequence++), data])) : chunk('IDAT', data),
		];
	});
	return Buffer.concat([head, chunk('acTL', Buffer.concat([u32(frames.length), u32(plays)])), ...body, chunk('IEND', Buffer.alloc(0))]);
}

module.exports = { encodePng, encodeApng, withChunks, chunk, CHANNELS };
