/**
 * Writes 16 and 32-bit PSD/PSB documents the way Photoshop does, which
 * ag-psd's writer cannot: layers in an `Lr16`/`Lr32` block, their channels
 * raw, PackBits or ZIP with or without prediction, and a raw or PackBits
 * composite. Samples come from `sample(channel, x, y)`, 0 to 1.
 */
const zlib = require('node:zlib');

/** One big-endian row of a channel. */
function sampleRow(depth, width, y, channel, sample) {
	const row = Buffer.alloc(width * depth / 8);
	for (let x = 0; x < width; x++) {
		const value = sample(channel, x, y);
		if (depth === 32) { row.writeFloatBE(value, x * 4); }
		else if (depth === 16) { row.writeUInt16BE(Math.round(Math.min(1, Math.max(0, value)) * 65535), x * 2); }
		else { row[x] = Math.round(Math.min(1, Math.max(0, value)) * 255); }
	}
	return row;
}

function packBits(row) {
	const out = [];
	for (let i = 0; i < row.length;) {
		let run = 1;
		while (i + run < row.length && run < 128 && row[i + run] === row[i]) { run++; }
		if (run >= 3) { out.push(257 - run, row[i]); i += run; continue; }
		const start = i;
		while (i < row.length && i - start < 128 && !(i + 2 < row.length && row[i] === row[i + 1] && row[i] === row[i + 2])) { i++; }
		out.push(i - start - 1, ...row.subarray(start, i));
	}
	return Buffer.from(out);
}

/** A row stored as differences; 32-bit rows byte by byte, first bytes first. */
function predict(row, depth) {
	const out = Buffer.from(row);
	if (depth === 16) {
		for (let at = row.length - 2; at >= 2; at -= 2) { out.writeUInt16BE((row.readUInt16BE(at) - row.readUInt16BE(at - 2)) & 0xffff, at); }
		return out;
	}
	const bytes = depth / 8, width = row.length / bytes;
	const planar = Buffer.alloc(row.length);
	for (let x = 0; x < width; x++) { for (let b = 0; b < bytes; b++) { planar[b * width + x] = row[x * bytes + b]; } }
	out[0] = planar[0];
	for (let at = 1; at < planar.length; at++) { out[at] = planar[at] - planar[at - 1]; }
	return out;
}

const uint = (value, size) => {
	const out = Buffer.alloc(size);
	out.writeUInt32BE(value >>> 0, size - 4);
	return out;
};
const int16 = value => { const out = Buffer.alloc(2); out.writeInt16BE(value); return out; };

/** The rows of all `channels`: row-length tables first, then the data. */
function storeRows(rows, compression, psb) {
	if (compression === 0) { return Buffer.concat(rows); }
	const packed = rows.map(packBits);
	const size = psb ? 4 : 2;
	return Buffer.concat([...packed.map(row => size === 4 ? uint(row.length, 4) : uint(row.length, 4).subarray(2)), ...packed]);
}

function storeLayerChannel(depth, compression, psb, layer, channel) {
	const width = layer.right - layer.left, height = layer.bottom - layer.top;
	const rows = [];
	for (let y = 0; y < height; y++) { rows.push(sampleRow(depth, width, y, channel, layer.sample)); }
	const stored = compression < 2 ? storeRows(rows, compression, psb)
		: zlib.deflateSync(Buffer.concat(compression === 3 ? rows.map(row => predict(row, depth)) : rows), { level: 1 });
	return Buffer.concat([int16(compression), stored]);
}

/**
 * `layers`: `{ left, top, right, bottom, channels: [-1, 0, 1, 2], compression, sample, name }`;
 * `composite`: `{ channels: 4, compression: 0 | 1, sample }`. A true `alpha`
 * marks the fourth composite channel as transparency (negative layer count).
 */
function writeDeepPsd({ width, height, depth, mode = 3, psb = false, alpha = false, layers = [], composite }) {
	const wide = psb ? 8 : 4;
	const stored = layers.map(layer => layer.channels.map(channel => storeLayerChannel(depth, layer.compression, psb, layer, channel)));
	const records = layers.map((layer, i) => {
		const name = Buffer.from(layer.name || `layer ${i}`, 'latin1');
		const pascal = Buffer.alloc(Math.ceil((name.length + 1) / 4) * 4);
		pascal[0] = name.length;
		name.copy(pascal, 1);
		return Buffer.concat([
			...[layer.top, layer.left, layer.bottom, layer.right].map(value => uint(value, 4)),
			int16(layer.channels.length),
			...layer.channels.flatMap((channel, c) => [int16(channel), uint(stored[i][c].length, wide)]),
			Buffer.from('8BIMnorm', 'latin1'), Buffer.from([255, 0, 0, 0]),
			uint(8 + pascal.length, 4), uint(0, 4), uint(0, 4), pascal,
		]);
	});
	let section = Buffer.alloc(0);
	if (layers.length) {
		let body = Buffer.concat([int16(alpha ? -layers.length : layers.length), ...records, ...stored.flat()]);
		body = Buffer.concat([body, Buffer.alloc((4 - body.length % 4) % 4)]);
		section = depth === 8
			? Buffer.concat([uint(body.length, wide), body, uint(0, 4)])
			: Buffer.concat([uint(0, wide), uint(0, 4), Buffer.from(`8BIMLr${depth}`, 'latin1'), uint(body.length, wide), body]);
	}
	const header = Buffer.alloc(26);
	header.write('8BPS', 0, 'latin1');
	header.writeUInt16BE(psb ? 2 : 1, 4);
	header.writeUInt16BE(composite.channels, 12);
	header.writeUInt32BE(height, 14);
	header.writeUInt32BE(width, 18);
	header.writeUInt16BE(depth, 22);
	header.writeUInt16BE(mode, 24);
	const rows = [];
	for (let c = 0; c < composite.channels; c++) {
		for (let y = 0; y < height; y++) { rows.push(sampleRow(depth, width, y, c, composite.sample)); }
	}
	return new Uint8Array(Buffer.concat([
		header, uint(0, 4), uint(0, 4), uint(section.length, wide), section,
		int16(composite.compression), storeRows(rows, composite.compression, psb),
	]));
}

module.exports = { writeDeepPsd };
