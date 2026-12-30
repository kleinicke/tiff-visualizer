'use strict';

const { deflateSync } = require('node:zlib');

/**
 * An interleaved colour TIFF just past the canvas side limit. Extrema sit off
 * every preview grid, the last strip or tile row is partial, and tile padding
 * holds values outside the image's range.
 */
function colorTiff({ bits, channels, le = true, compression = 1, predictor = 1, tile = null, width = 32801, height = 53, stripRows = 13, sampleAt }) {
	const max = 2 ** bits - 1;
	const size = bits / 8;
	const sample = sampleAt ?? ((x, y, c) => x === 7 && y === 1 ? (c === 1 ? max : 3)
		: x === 9 && y === 2 ? (c === 2 ? 0 : 5)
			: (x * (17 + c * 6) + y * (79 - c * 12) + c * 41) % (max - 1) + 1);
	const blockWidth = tile ? tile[0] : width;
	const blockHeight = tile ? tile[1] : stripRows;
	const across = tile ? Math.ceil(width / blockWidth) : 1;
	const down = Math.ceil(height / blockHeight);
	const blocks = [];
	for (let by = 0; by < down; by++) {
		for (let bx = 0; bx < across; bx++) {
			const rows = tile ? blockHeight : Math.min(blockHeight, height - by * blockHeight);
			const bytes = new Uint8Array(rows * blockWidth * channels * size);
			const view = new DataView(bytes.buffer);
			for (let r = 0; r < rows; r++) {
				const previous = new Array(channels).fill(0);
				for (let col = 0; col < blockWidth; col++) {
					const x = bx * blockWidth + col, y = by * blockHeight + r;
					for (let c = 0; c < channels; c++) {
						const inside = x < width && y < height;
						const value = inside ? sample(x, y, c) : (x + y + c) % 2 ? max : 0;
						// Predictor 2 stores each sample minus the same channel of the pixel before it.
						const stored = predictor === 2 ? (value - previous[c]) & max : value;
						previous[c] = value;
						const at = (r * blockWidth + col) * channels + c;
						if (size === 1) { bytes[at] = stored; } else { view.setUint16(at * 2, stored, le); }
					}
				}
			}
			blocks.push(compression === 8 ? deflateSync(bytes) : bytes);
		}
	}
	const n = blocks.length;
	const tags = [
		[256, 4, [width]], [257, 4, [height]], [258, 3, new Array(channels).fill(bits)], [259, 3, [compression]],
		[262, 3, [2]], [277, 3, [channels]], [284, 3, [1]], [317, 3, [predictor]],
		...(channels === 4 ? [[338, 3, [2]]] : []),
		...(tile
			? [[322, 4, [blockWidth]], [323, 4, [blockHeight]], [324, 4, null], [325, 4, blocks.map(block => block.length)]]
			: [[273, 4, null], [278, 4, [blockHeight]], [279, 4, blocks.map(block => block.length)]]),
	].sort((a, b) => a[0] - b[0]);
	const typeSize = { 3: 2, 4: 4 };
	const directoryEnd = 8 + 2 + tags.length * 12 + 4;
	let extra = directoryEnd;
	const placed = tags.map(([tag, type, values]) => {
		const count = values ? values.length : n;
		const total = count * typeSize[type];
		const at = total > 4 ? extra : -1;
		if (total > 4) { extra += total + (total & 1); }
		return { tag, type, values, count, at };
	});
	const header = new Uint8Array(extra);
	const view = new DataView(header.buffer);
	header.fill(le ? 73 : 77, 0, 2);
	view.setUint16(2, 42, le); view.setUint32(4, 8, le); view.setUint16(8, tags.length, le);
	let offset = extra;
	const offsets = blocks.map(block => { const at = offset; offset += block.length; return at; });
	placed.forEach(({ tag, type, values, count, at }, i) => {
		const pos = 10 + i * 12;
		view.setUint16(pos, tag, le); view.setUint16(pos + 2, type, le); view.setUint32(pos + 4, count, le);
		const list = values || offsets;
		const write = (where, value) => type === 3 ? view.setUint16(where, value, le) : view.setUint32(where, value, le);
		if (at < 0) { list.forEach((value, k) => write(pos + 8 + k * typeSize[type], value)); }
		else { view.setUint32(pos + 8, at, le); list.forEach((value, k) => write(at + k * typeSize[type], value)); }
	});
	return { bytes: new Uint8Array(Buffer.concat([header, ...blocks])), width, height, max, sample, blockWidth, blockHeight };
}

module.exports = { colorTiff };
