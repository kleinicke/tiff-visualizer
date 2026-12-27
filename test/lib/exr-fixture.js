'use strict';

const i32 = (...values) => { const out = Buffer.alloc(values.length * 4); values.forEach((v, i) => out.writeInt32LE(v, i * 4)); return out; };
const f32 = (...values) => { const out = Buffer.alloc(values.length * 4); values.forEach((v, i) => out.writeFloatLE(v, i * 4)); return out; };
const attribute = (name, type, value) => Buffer.concat([Buffer.from(`${name}\0${type}\0`), i32(value.length), value]);

/**
 * An uncompressed float32 EXR, one scanline a block. `sample(x, y, c)` gives the
 * value of `channels[c]` in the stored part, which starts at `left`, `top` of a
 * frame of `frameWidth` x `frameHeight`.
 */
function encodeExr({ width, height, channels, sample, left = 0, top = 0, frameWidth = width, frameHeight = height, pixelAspect = 1, chromaticities }) {
	// The file lists the channels by name.
	const order = channels.map((name, c) => ({ name, c })).sort((a, b) => a.name < b.name ? -1 : 1);
	const list = Buffer.concat([...order.map(({ name }) => Buffer.concat([Buffer.from(`${name}\0`), i32(2, 0, 1, 1)])), Buffer.from([0])]);
	const header = Buffer.concat([
		i32(20000630, 2), attribute('channels', 'chlist', list), attribute('compression', 'compression', Buffer.from([0])),
		...(chromaticities ? [attribute('chromaticities', 'chromaticities', f32(...chromaticities))] : []),
		attribute('dataWindow', 'box2i', i32(left, top, left + width - 1, top + height - 1)),
		attribute('displayWindow', 'box2i', i32(0, 0, frameWidth - 1, frameHeight - 1)),
		attribute('lineOrder', 'lineOrder', Buffer.from([0])), attribute('pixelAspectRatio', 'float', f32(pixelAspect)),
		attribute('screenWindowCenter', 'v2f', f32(0, 0)), attribute('screenWindowWidth', 'float', f32(1)), Buffer.from([0]),
	]);
	const blocks = Array.from({ length: height }, (_, y) => Buffer.concat([i32(top + y, width * 4 * order.length),
		...order.map(({ c }) => f32(...Array.from({ length: width }, (_, x) => sample(x, y, c))))]));
	const table = Buffer.alloc(height * 8);
	blocks.forEach((block, y) => table.writeBigUInt64LE(BigInt(header.length + table.length + y * block.length), y * 8));
	return Buffer.concat([header, table, ...blocks]);
}

module.exports = { encodeExr };
